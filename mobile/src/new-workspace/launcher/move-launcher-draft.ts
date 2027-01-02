import * as z from 'zod'
import {
  loadDurableDraftFields,
  readDurableDraftFields,
  persistDurableDraftFields,
  updateDurableDraftField
} from '../../drafts/durable-draft-fields'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { durableDraftRowKey } from '../../drafts/durable-draft-rows'
import { clearLauncherStart } from './launcher-start-id'
import { forgetRestoredSource, hasRestoredSource } from './launcher-restored-source'

/** The files line said of each computer, as worded then: the app's language can change. */
function filesLines(saved: string | undefined): Record<string, string> {
  try {
    return z.record(z.string(), z.string()).parse(JSON.parse(saved || '{}'))
  } catch {
    return {}
  }
}

const noticeLines = (notice: string | undefined) => (notice ?? '').split('\n').filter(Boolean)

/** Takes what was typed along to another computer. Files stay: they were uploaded to the first. */
export async function moveLauncherDraft(
  from: string,
  to: string,
  filesStayedOn: (hostId: string) => string,
  project: string | null,
  /** Where the other computer was last to start. */
  place = ''
): Promise<false | { project: string | null }> {
  if (from === to) {
    return { project }
  }
  const source = durableDraftRowKey(from, 'workspaceCreate', '', from)
  const target = durableDraftRowKey(to, 'workspaceCreate', '', to)
  const loaded = await Promise.all([
    loadDurableDraftFields(source, from, 'retry'),
    loadDurableDraftFields(target, to, 'retry')
  ])
  if (!loaded.every(Boolean)) {
    return false
  }
  const origin = readDurableDraftFields(source)
  const before = readDurableDraftFields(target)
  const moved = (['prompt', 'note'] as const).map((field) => ({
    field,
    text: origin[field] ?? ''
  }))
  const existing =
    before.prompt?.trim() || before.note?.trim() || before.attachments || hasRestoredSource(target)
  if (existing && !moved.some(({ text }) => text.trim())) {
    if (origin.attachments) {
      updateDurableDraftField(
        target,
        'notice',
        [before.notice, filesStayedOn(from)].filter(Boolean).join('\n'),
        to
      )
      updateDurableDraftField(
        target,
        'filesOn',
        JSON.stringify({ ...filesLines(before.filesOn), [from]: filesStayedOn(from) }),
        to
      )
      await persistDurableDraftFields(target)
    }
    return { project: null }
  }
  for (const { field, text } of moved) {
    if (text.trim()) {
      // Something left there earlier is kept after it.
      updateDurableDraftField(
        target,
        field,
        (current) => (current.trim() && current !== text ? `${text}\n\n${current}` : text),
        to
      )
    }
  }
  // Who does it stays as shown; a bot belongs to its computer.
  const agent = origin.agentChoice
  if (agent && !origin.botChoice) {
    updateDurableDraftField(target, 'agentChoice', agent, to)
  }
  if ((agent && !origin.botChoice) || moved.some(({ text }) => text.trim())) {
    updateDurableDraftField(target, 'botChoice', '', to)
  }
  updateDurableDraftField(target, 'runHost', LOCAL_EXECUTION_HOST_ID, to)
  updateDurableDraftField(target, 'project', project ?? '', to)
  updateDurableDraftField(target, 'place', place, to)
  const { [to]: saidOfTarget, ...saidOfOthers } = filesLines(origin.filesOn)
  const files = {
    ...filesLines(before.filesOn),
    ...saidOfOthers,
    ...(origin.attachments ? { [from]: filesStayedOn(from) } : {})
  }
  const notices = new Set([
    ...noticeLines(before.notice),
    // Said of the computer it goes back to, it would be wrong there.
    ...noticeLines(origin.notice).filter((line) => line !== saidOfTarget),
    ...(origin.attachments ? [filesStayedOn(from)] : [])
  ])
  updateDurableDraftField(target, 'notice', [...notices].join('\n'), to)
  updateDurableDraftField(
    target,
    'filesOn',
    Object.keys(files).length ? JSON.stringify(files) : '',
    to
  )
  const after = readDurableDraftFields(target)
  const rollbackTarget = async () => {
    for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (before[field] !== after[field]) {
        updateDurableDraftField(
          target,
          field,
          (current) => (current === (after[field] ?? '') ? (before[field] ?? '') : current),
          to
        )
      }
    }
    await persistDurableDraftFields(target)
  }
  if (
    !(await persistDurableDraftFields(target, [
      'agentChoice',
      'botChoice',
      'runHost',
      'project',
      'place',
      'notice',
      'filesOn'
    ]))
  ) {
    await rollbackTarget()
    return false
  }
  if (origin.prompt?.trim() && !(await clearLauncherStart(source, { restoreOnFailure: true }))) {
    await rollbackTarget()
    return false
  }
  // Its project was just replaced.
  forgetRestoredSource(target)
  for (const { field, text } of moved) {
    updateDurableDraftField(source, field, (current) => (current === text ? '' : current), from)
  }
  if (origin.notice) {
    updateDurableDraftField(
      source,
      'notice',
      (current) => (current === origin.notice ? '' : current),
      from
    )
  }
  return { project }
}
