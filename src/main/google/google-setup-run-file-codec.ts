import { createHash } from 'node:crypto'
import { setImmediate as yieldToHost } from 'node:timers/promises'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  GOOGLE_SETUP_STEPS,
  GoogleSetupRunSchema,
  GoogleSetupStepStateSchema,
  type GoogleSetupRun
} from '#shared/google/google-setup-run'
import { googleChoices } from '#shared/google/google-scopes'
import { googleSetupAnsweredServices } from '#shared/google/google-setup-card-view'
import type { GoogleSetupRunMap } from './google-setup-active-runs'
import { GOOGLE_SETUP_FINISHED_OUTSIDE_NOTE } from './google-setup-rules'

const StoredMarkerSchema = lazyZodSchema(() => z.object({ gmailReadOnly: z.boolean().optional() }))
const READ_ONLY_COPY = 'services:gmail-readonly:'

function progressSnapshot(run: GoogleSetupRun): string {
  return [
    ...GOOGLE_SETUP_STEPS.map((step) => run.steps[step]?.status ?? ''),
    Number(run.state === 'done'),
    Number(run.cardCopies?.progress !== undefined),
    Number(run.cardCopies?.connect !== undefined),
    Number(run.cardCopies?.connected !== undefined)
  ].join(',')
}

function pageFingerprint(run: GoogleSetupRun): string {
  return createHash('sha256')
    .update(JSON.stringify(run.browserPageId ?? null))
    .digest('hex')
}

function completionProgress(run: GoogleSetupRun): number {
  const connect = run.steps.connect?.status
  return (
    Number(connect === 'done' || connect === 'skipped') +
    Number(run.state === 'done') +
    Number(run.cardCopies?.connected !== undefined)
  )
}

function readOnlyCopyKey(run: GoogleSetupRun, progress?: number | string): string {
  const choices = googleChoices(run.services ?? [])
    .filter((choice) => choice !== 'gmail-readonly')
    .sort()
  const answer = run.answers.services
  const fingerprint = JSON.stringify([
    choices,
    answer?.values ?? null,
    answer?.at ?? null,
    answer?.typed ?? null,
    ...(progress === undefined ? [] : [run.id, progress])
  ])
  return READ_ONLY_COPY + createHash('sha256').update(fingerprint).digest('hex')
}

function progressCopyKey(run: GoogleSetupRun): string {
  const baseline = `${progressSnapshot(run)}:${pageFingerprint(run)}`
  return `${readOnlyCopyKey(run, baseline)}:${baseline}`
}

function cardDeliveryChanges(run: GoogleSetupRun, revision: number, firstCopies: number): number {
  // A replacement batch shares one reservation revision and one confirmation, even for several cards.
  const confirmed = new Set<number>()
  for (const [key, copy] of Object.entries(run.cardCopies ?? {})) {
    if (run.cardChats?.[key] && copy > revision && copy < run.revision) {
      confirmed.add(copy)
    }
  }
  const reserved = new Set(confirmed)
  for (const { copy } of Object.values(run.cardWrites ?? {})) {
    if (copy > revision && copy <= run.revision) {
      reserved.add(copy)
    }
  }
  // A first copy can share the replacement's reservation.
  return Math.max(firstCopies, reserved.size) + confirmed.size
}

function progressCopyIsCurrent(run: GoogleSetupRun, key: string, revision: number): boolean {
  const separator = key.indexOf(':', READ_ONLY_COPY.length)
  if (separator === -1) {
    return false
  }
  const baseline = key.slice(separator + 1)
  const [snapshot, page, extra] = baseline.split(':')
  if (extra !== undefined || !/^[0-9a-f]{64}$/.test(page)) {
    return false
  }
  if (readOnlyCopyKey(run, baseline) !== key.slice(0, separator)) {
    return false
  }
  const fields = snapshot.split(',')
  if (fields.length !== GOOGLE_SETUP_STEPS.length + 4) {
    return false
  }
  const statuses = fields.slice(0, GOOGLE_SETUP_STEPS.length)
  if (
    statuses.some(
      (status) => status !== '' && !GoogleSetupStepStateSchema.safeParse({ status }).success
    ) ||
    fields.slice(GOOGLE_SETUP_STEPS.length).some((value) => value !== '0' && value !== '1')
  ) {
    return false
  }

  let changes = 0
  const finishedOutsideTimes = new Set<number>()
  for (const [index, step] of GOOGLE_SETUP_STEPS.entries()) {
    const current = run.steps[step]
    if (!current || statuses[index] === current.status) {
      continue
    }
    if (
      current.status === 'done' &&
      current.note === GOOGLE_SETUP_FINISHED_OUTSIDE_NOTE &&
      current.at !== undefined
    ) {
      finishedOutsideTimes.add(current.at)
    } else {
      changes += 1
    }
  }
  changes += finishedOutsideTimes.size
  const [done, progress, connect, connected] = fields.slice(GOOGLE_SETUP_STEPS.length)
  changes += Number(done === '0' && run.state === 'done')
  const firstCopies =
    Number(progress === '0' && run.cardCopies?.progress !== undefined) +
    Number(connect === '0' && run.cardCopies?.connect !== undefined) +
    Number(connected === '0' && run.cardCopies?.connected !== undefined)
  changes += cardDeliveryChanges(run, revision, firstCopies)
  changes += Number(page !== pageFingerprint(run))
  return run.revision >= revision && run.revision - revision <= changes
}

function readOnlyCopyIsCurrent(run: GoogleSetupRun): boolean {
  const copies = run.cardCopies ?? {}
  const previousRevision = copies[readOnlyCopyKey(run)]
  if (previousRevision === run.revision) {
    return true
  }
  for (const [key, revision] of Object.entries(copies)) {
    if (key.startsWith(READ_ONLY_COPY) && progressCopyIsCurrent(run, key, revision)) {
      return true
    }
  }
  const progress = completionProgress(run)
  // A legacy completion can add revisions without changing the saved service choice.
  for (let initial = 0; initial <= 3; initial += 1) {
    const revision = copies[readOnlyCopyKey(run, initial)]
    if (
      revision !== undefined &&
      run.revision >= revision &&
      run.revision - revision <= Math.max(0, progress - initial)
    ) {
      return true
    }
  }
  return false
}

function parseStoredRun(value: unknown): GoogleSetupRun {
  const run = GoogleSetupRunSchema.parse(value)
  const { gmailReadOnly } = StoredMarkerSchema.parse(value)
  const markers = Object.keys(run.cardCopies ?? {}).filter((key) => key.startsWith(READ_ONLY_COPY))
  const recoverCopy =
    markers.length > 0 &&
    gmailReadOnly === undefined &&
    !!run.services &&
    !run.services.includes('gmail') &&
    readOnlyCopyIsCurrent(run)
  if (markers.length && run.cardCopies) {
    for (const key of markers) {
      delete run.cardCopies[key]
    }
    if (Object.keys(run.cardCopies).length === 0) {
      delete run.cardCopies
    }
  }
  const answer = run.answers.services
  // A false marker preserves the original receipt without reviving Gmail on older hosts.
  if (gmailReadOnly === false && answer && !answer.values.includes('gmail-readonly')) {
    answer.values.unshift('gmail-readonly')
  }
  const answered = googleSetupAnsweredServices(run)
  const savedChoices = run.services
  const answeredWithoutReadOnly = answered?.filter((choice) => choice !== 'gmail-readonly')
  const normalizedSaved = savedChoices && googleChoices(savedChoices)
  // Older hosts drop the marker when saving, but retain the owner's answer.
  const recoverAnswer =
    gmailReadOnly === undefined &&
    markers.length === 0 &&
    answered?.includes('gmail-readonly') &&
    normalizedSaved &&
    !normalizedSaved.includes('gmail') &&
    answeredWithoutReadOnly?.length === normalizedSaved.length &&
    answeredWithoutReadOnly.every((choice) => normalizedSaved.includes(choice))
  if (
    (gmailReadOnly === true || recoverAnswer || recoverCopy) &&
    savedChoices &&
    !savedChoices.includes('gmail')
  ) {
    run.services = googleChoices([...savedChoices, 'gmail-readonly'])
  }
  if (
    (recoverAnswer || recoverCopy) &&
    (run.state === 'done' ||
      (run.state === 'running' &&
        (run.steps.connect?.status === 'done' || run.steps.connect?.status === 'skipped')))
  ) {
    run.state = 'running'
    delete run.steps.connect
    delete run.cardWrites?.connected
    delete run.cardChats?.connect
    run.revision += 1
  }
  return run
}

const FileSchema = lazyZodSchema(() =>
  z.object({ runs: z.record(z.string(), z.unknown()).default({}) }).transform(({ runs }) => ({
    runs: Object.fromEntries(Object.entries(runs).map(([id, run]) => [id, parseStoredRun(run)]))
  }))
)

export function parseGoogleSetupRunsText(text: string): GoogleSetupRunMap {
  return FileSchema.parse(JSON.parse(text)).runs
}

// Large profiles are parsed and validated one bot at a time, yielding between token batches.
export async function readLargeGoogleSetupRuns(text: string): Promise<GoogleSetupRunMap> {
  const { FlexAssembler, objectRule } = await import('stream-json/core/utils/flex-assembler.js')
  const { createJsonTokenReader } = await import('../../shared/json-stream/json-token-reader')
  const runs: GoogleSetupRunMap = Object.create(null)
  const assembler = new FlexAssembler<{ runs?: unknown }>({
    objectRules: [
      objectRule<GoogleSetupRunMap>({
        filter: (path) => path.length === 1 && path[0] === 'runs',
        create: () => runs,
        add: (target, id, value) => {
          target[id] = parseStoredRun(value)
        }
      })
    ]
  })
  const reader = createJsonTokenReader((token) => assembler.consume(token))
  const chunk = 8 * 1024
  for (let offset = 0; offset < text.length; offset += chunk) {
    reader.write(text.slice(offset, offset + chunk))
    await yieldToHost()
  }
  reader.end()
  return assembler.current?.runs === runs ? runs : FileSchema.parse(assembler.current).runs
}

export function* encodeGoogleSetupRuns(runs: GoogleSetupRunMap): Generator<string> {
  let chunk = '{"runs":{'
  let comma = ''
  for (const botId of Object.keys(runs)) {
    const run = runs[botId]
    const readOnly = run.services?.includes('gmail-readonly') ?? false
    const saved = readOnly
      ? {
          ...run,
          services: run.services?.filter((choice) => choice !== 'gmail-readonly'),
          // Older hosts retain card copy keys while dropping unknown top-level fields.
          cardCopies: {
            ...run.cardCopies,
            [progressCopyKey(run)]: run.revision
          },
          gmailReadOnly: true
        }
      : run.answers.services?.values.includes('gmail-readonly')
        ? {
            ...run,
            answers: {
              ...run.answers,
              services: {
                ...run.answers.services,
                values: run.answers.services.values.filter((choice) => choice !== 'gmail-readonly')
              }
            },
            gmailReadOnly: false
          }
        : run
    chunk += `${comma}${JSON.stringify(botId)}:${JSON.stringify(saved)}`
    comma = ','
    if (chunk.length >= 64 * 1024) {
      yield chunk
      chunk = ''
    }
  }
  yield `${chunk}}}\n`
}
