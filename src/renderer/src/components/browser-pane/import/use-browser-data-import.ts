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
        void window.api.browser.sessionImportSources?.stop(op.id).catch(() => {})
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
    void window.api.browser.sessionImportSources?.stop(op.id).catch(() => {})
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

  async function start(run: BrowserImportRun, retry?: BrowserImportCategory) {
    if (operation.current) {
      return
    }
    const selection = retry ? { ...NO_CATEGORIES, [retry]: true } : run.categories
    const op: Operation = { id: createNonSecureContextUuid() }
    operation.current = op
    let outcome: RunBrowserDataImportResult =
      retry && progress
        ? { results: { ...progress.results }, historyMergedCount: progress.historyMergedCount }
        : { results: {}, historyMergedCount: null }
    const errors = { ...(retry ? progress?.errors : {}) }
    if (retry) {
      delete errors[retry]
      delete outcome.results[retry]
    }
    const plan = steps(run, selection)
    let currentRun = run
    const paint = (active: BrowserDataImportSelection | null) => {
      setProgress({
        ...outcome,
        run: currentRun,
        active,
        preparing: Boolean(active?.extensions && !retry),
        errors: { ...errors },
        retrying: Boolean(retry),
        stopped: op.cancel === 'stop'
      })
    }
    const off = selection.extensions
      ? window.api.browser.onExtensionInstallPrompt((request) => {
          if (request.importReview?.runId !== op.id || op.cancel || operation.current !== op) {
            return
          }
          op.approval = request
          setProgress((state) => state && { ...state, preparing: false })
          setApproval(request)
        })
      : undefined
    function recordFailure(categories: BrowserDataImportSelection, failure: ImportFailure) {
      for (const category of BROWSER_IMPORT_CATEGORY_ORDER) {
        if (categories[category]) {
          errors[category] = failure
        }
      }
    }
    async function runSteps() {
      let sourceFailure: ImportFailure | undefined
      for (const { source, categories, sourceStep } of plan) {
        if (op.cancel || !mounted.current) {
          break
        }
        // A whole-source failure ends the installed run. Independent files can still import.
        if (sourceStep && sourceFailure) {
          recordFailure(categories, sourceFailure)
          continue
        }
        paint(categories)
        try {
          const next = await runBrowserDataImport({
            profileId,
            option: source,
            categoriesToRun: categories,
            existingResults: outcome.results,
            existingHistoryMergedCount: outcome.historyMergedCount,
            pageRoute,
            sshTargetId,
            cookiesOnlyRemote,
            runId: op.id,
            sourceStep,
            extensionIds: categories.extensions ? run.extensionIds : undefined,
            sites: categories.cookies && source.browserFamily !== 'file' ? run.sites : undefined
          })
          if (op.cancel === 'stop') {
            for (const category of BROWSER_IMPORT_CATEGORY_ORDER) {
              if (categories[category] && next.results[category]?.status === 'error') {
                delete next.results[category]
              }
            }
          }
          if (op.approval && !op.cancel) {
            op.cancel = 'back'
            void window.api.browser.sessionImportSources?.stop(op.id).catch(() => {})
          }
          if (categories.extensions && op.skip) {
            currentRun = { ...run, categories: { ...run.categories, extensions: false } }
          } else {
            outcome = next
          }
        } catch (error) {
          if (op.cancel || !mounted.current) {
            break
          }
          const message =
            error instanceof Error
              ? error.message
              : t('browser.import.failed', 'Couldn’t import this data. Try again.')
          if (source.machine) {
            setProgress(null)
            sourceChanged(message)
            return
          }
          const failure = { message, expired: error instanceof ImportSourceExpiredError }
          recordFailure(categories, failure)
          if (sourceStep) {
            sourceFailure = failure
            void window.api.browser.sessionImportSources?.stop(op.id).catch(() => {})
          }
        }
      }
      if (!mounted.current) {
        return
      }
      if (op.cancel === 'back') {
        setProgress(progress)
        return
      }
      paint(null)
      onCompleted?.(outcome.results)
    }
    await runSteps().finally(() => {
      off?.()
      operation.current = null
      if (mounted.current) {
        setApproval(null)
      }
    })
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
