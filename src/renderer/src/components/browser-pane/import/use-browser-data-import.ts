import { useEffect, useRef, useState } from 'react'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import {
  BROWSER_IMPORT_CATEGORY_ORDER,
  NO_CATEGORIES,
  hasAnyCategorySelected,
  type BrowserImportRun,
  type BrowserImportSourceOption
} from '@/lib/browser/cookies/browser-data-import-model'
import type { BrowserExtensionInstallPromptRequest } from '#shared/browser/extensions/browser-extension-webstore'
import type {
  BrowserDataImportRequest,
  BrowserDataImportSelection,
  BrowserImportCategory,
  BrowserImportFile
} from '#shared/browser/import/browser-data-import-types'
import {
  ImportSourceExpiredError,
  runBrowserDataImport,
  type RunBrowserDataImportResult
} from './browser-data-import-runner'
import type { BrowserDataImportDialogProps } from './BrowserDataImportDialog'
import type { BrowserImportSources } from './use-browser-import-sources'

export function fileSource(file: BrowserImportFile): BrowserImportSourceOption {
  return {
    key: file.id,
    browserFamily: 'file',
    browserLabel: file.name,
    profileName: '',
    profileDirectory: file.id,
    available: { ...NO_CATEGORIES, [file.kind]: true }
  }
}

type Step = {
  source: BrowserImportSourceOption
  categories: BrowserDataImportSelection
  sourceStep?: BrowserDataImportRequest['sourceStep']
}

function steps(run: BrowserImportRun, selection: BrowserDataImportSelection): Step[] {
  const plan: Step[] = []
  const { source, files } = run
  const browser = { ...NO_CATEGORIES }
  // Get permission before committing other data. Keep a browser's passwords and cookies together for one OS prompt.
  if (selection.extensions) {
    plan.push({ source, categories: { ...NO_CATEGORIES, extensions: true } })
  }
  for (const kind of ['passwords', 'cookies'] as const) {
    if (!selection[kind]) {
      continue
    }
    const file = files[kind]
    if (file) {
      plan.push({ source: fileSource(file), categories: { ...NO_CATEGORIES, [kind]: true } })
    } else {
      browser[kind] = true
    }
  }
  if (hasAnyCategorySelected(browser)) {
    plan.push({ source, categories: browser })
  }
  if (selection.history) {
    plan.push({ source, categories: { ...NO_CATEGORIES, history: true } })
  }
  if (source.browserFamily !== 'folder' && source.browserFamily !== 'file') {
    const installed = plan.filter((step) => step.source === source)
    if (installed.length > 1) {
      installed.forEach((step, index) => {
        step.sourceStep = index === 0 ? 'first' : index === installed.length - 1 ? 'last' : 'next'
      })
    }
  }
  return plan
}

type ImportFailure = { message: string; expired: boolean }

export type ImportProgress = RunBrowserDataImportResult & {
  run: BrowserImportRun
  active: BrowserDataImportSelection | null
  preparing: boolean
  errors: Partial<Record<BrowserImportCategory, ImportFailure>>
  stopped: boolean
  retrying: boolean
}

type Operation = {
  id: string
  cancel?: 'stop' | 'back'
  skip?: boolean
  approval?: BrowserExtensionInstallPromptRequest
}

type ImportAttempt = {
  op: Operation
  retry: BrowserImportCategory | undefined
  /** The run as shown; loses a category the user skipped. */
  run: BrowserImportRun
  outcome: RunBrowserDataImportResult
  errors: ImportProgress['errors']
}

/** A retry keeps what the earlier attempt did for the other categories. */
function beginAttempt(
  op: Operation,
  run: BrowserImportRun,
  retry: BrowserImportCategory | undefined,
  progress: ImportProgress | null
): ImportAttempt {
  const outcome: RunBrowserDataImportResult =
    retry && progress
      ? { results: { ...progress.results }, historyMergedCount: progress.historyMergedCount }
      : { results: {}, historyMergedCount: null }
  const errors = { ...(retry ? progress?.errors : {}) }
  if (retry) {
    delete errors[retry]
    delete outcome.results[retry]
  }
  return { op, retry, run, outcome, errors }
}

function attemptProgress(
  { op, retry, run, outcome, errors }: ImportAttempt,
  active: BrowserDataImportSelection | null
): ImportProgress {
  return {
    ...outcome,
    run,
    active,
    preparing: Boolean(active?.extensions && !retry),
    errors: { ...errors },
    retrying: Boolean(retry),
    stopped: op.cancel === 'stop'
  }
}

function recordFailure(
  errors: ImportProgress['errors'],
  categories: BrowserDataImportSelection,
  failure: ImportFailure
): void {
  for (const category of BROWSER_IMPORT_CATEGORY_ORDER) {
    if (categories[category]) {
      errors[category] = failure
    }
  }
}

/** Stopping makes the running categories fail; that is not an error to show. */
function dropErrorsOfStoppedStep(
  results: RunBrowserDataImportResult['results'],
  categories: BrowserDataImportSelection
): void {
  for (const category of BROWSER_IMPORT_CATEGORY_ORDER) {
    if (categories[category] && results[category]?.status === 'error') {
      delete results[category]
    }
  }
}

function stopImportOnHost(op: Operation): void {
  void window.api.browser.sessionImportSources?.stop(op.id).catch(() => {})
}

function keepStepResult(
  attempt: ImportAttempt,
  categories: BrowserDataImportSelection,
  result: RunBrowserDataImportResult
): void {
  const { op, run } = attempt
  if (op.cancel === 'stop') {
    dropErrorsOfStoppedStep(result.results, categories)
  }
  if (op.approval && !op.cancel) {
    op.cancel = 'back'
    stopImportOnHost(op)
  }
  if (categories.extensions && op.skip) {
    attempt.run = { ...run, categories: { ...run.categories, extensions: false } }
  } else {
    attempt.outcome = result
  }
}

export function useBrowserDataImport(
  { profileId, pageRoute, onCompleted }: BrowserDataImportDialogProps,
  { sshTargetId, cookiesOnlyRemote }: BrowserImportSources,
  sourceChanged: (error: string) => void
) {
  const t = useTranslate()
  const mounted = useMountedRef()
  const operation = useRef<Operation | null>(null)
  const [progress, setProgress] = useState<ImportProgress | null>(null)
  const [approval, setApproval] = useState<BrowserExtensionInstallPromptRequest | null>(null)

  useEffect(
    () => () => {
      const op = operation.current
      if (op) {
        op.cancel = 'stop'
        stopImportOnHost(op)
      }
    },
    []
  )

  function stop(reason: 'stop' | 'back') {
    const op = operation.current
    if (!op || op.cancel) {
      return
    }
    op.cancel = reason
    if (reason === 'stop') {
      setProgress((state) => state && { ...state, stopped: true })
    }
    stopImportOnHost(op)
    if (op.approval) {
      void window.api.browser
        .respondExtensionInstallPrompt({ requestId: op.approval.requestId, accepted: false })
        .catch(() => {})
    }
  }

  async function approve(accepted: boolean) {
    const op = operation.current
    if (!op?.approval || op.cancel) {
      return
    }
    const { requestId } = op.approval
    op.approval = undefined
    op.skip = !accepted
    setApproval(null)
    const handled = await window.api.browser
      .respondExtensionInstallPrompt({ requestId, accepted })
      .catch(() => false)
    if (!handled && operation.current === op) {
      stop('back')
    }
  }

  function askAboutExtensions(op: Operation) {
    return window.api.browser.onExtensionInstallPrompt((request) => {
      if (request.importReview?.runId !== op.id || op.cancel || operation.current !== op) {
        return
      }
      op.approval = request
      setProgress((state) => state && { ...state, preparing: false })
      setApproval(request)
    })
  }

  async function start(run: BrowserImportRun, retry?: BrowserImportCategory) {
    if (operation.current) {
      return
    }
    const selection = retry ? { ...NO_CATEGORIES, [retry]: true } : run.categories
    const op: Operation = { id: createNonSecureContextUuid() }
    operation.current = op
    const attempt = beginAttempt(op, run, retry, progress)
    const plan = steps(run, selection)
    const off = selection.extensions ? askAboutExtensions(op) : undefined
    await runSteps(attempt, plan).finally(() => {
      off?.()
      operation.current = null
      if (mounted.current) {
        setApproval(null)
      }
    })
  }

  async function runSteps(attempt: ImportAttempt, plan: Step[]) {
    const { op, errors, run } = attempt
    let sourceFailure: ImportFailure | undefined
    for (const { source, categories, sourceStep } of plan) {
      if (op.cancel || !mounted.current) {
        break
      }
      // A whole-source failure ends the installed run. Independent files can still import.
      if (sourceStep && sourceFailure) {
        recordFailure(errors, categories, sourceFailure)
        continue
      }
      setProgress(attemptProgress(attempt, categories))
      try {
        const result = await runBrowserDataImport({
          profileId,
          option: source,
          categoriesToRun: categories,
          existingResults: attempt.outcome.results,
          existingHistoryMergedCount: attempt.outcome.historyMergedCount,
          pageRoute,
          sshTargetId,
          cookiesOnlyRemote,
          runId: op.id,
          sourceStep,
          extensionIds: categories.extensions ? run.extensionIds : undefined,
          sites: categories.cookies && source.browserFamily !== 'file' ? run.sites : undefined
        })
        keepStepResult(attempt, categories, result)
      } catch (error) {
        if (op.cancel || !mounted.current) {
          break
        }
        const failure = importFailure(error)
        if (source.machine) {
          setProgress(null)
          sourceChanged(failure.message)
          return
        }
        recordFailure(errors, categories, failure)
        if (sourceStep) {
          sourceFailure = failure
          stopImportOnHost(op)
        }
      }
    }
    finish(attempt)
  }

  function importFailure(error: unknown): ImportFailure {
    return {
      message:
        error instanceof Error
          ? error.message
          : t('browser.import.failed', 'Couldn’t import this data. Try again.'),
      expired: error instanceof ImportSourceExpiredError
    }
  }

  function finish(attempt: ImportAttempt) {
    if (!mounted.current) {
      return
    }
    if (attempt.op.cancel === 'back') {
      setProgress(progress)
      return
    }
    setProgress(attemptProgress(attempt, null))
    onCompleted?.(attempt.outcome.results)
  }

  // Keep the checklist in place until the store has supplied the actual permissions.
  return {
    preparing: Boolean(progress?.preparing),
    progress: progress?.preparing ? null : progress,
    approval,
    approve,
    canStop: !cookiesOnlyRemote,
    stop,
    start,
    retry: (category: BrowserImportCategory) => {
      if (progress) {
        void start(progress.run, category)
      }
    },
    reset: () => setProgress(null)
  }
}

export type DataImporter = ReturnType<typeof useBrowserDataImport>
