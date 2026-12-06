import { CheckCircle2, Terminal, XCircle } from 'lucide-react'
import type { AiMemoryStatus } from '../../../../../shared/ai-memory/ai-memory-types'
import { useTranslate } from '@/i18n/use-translate'
import { Badge } from '@/components/ui/badge'

export type AiMemoryConnectionTestResult = {
  status: AiMemoryStatus
  latencyMs: number
  testedAt: string
  errorMessage?: string
}

export function AiMemoryConnectionResult({
  result,
  fallbackError
}: {
  result: AiMemoryConnectionTestResult | null
  fallbackError?: string
}): React.JSX.Element | null {
  const t = useTranslate()

  if (!result) {
    if (!fallbackError) {
      return null
    }
    return (
      <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-2xs text-destructive">
        <XCircle className="mt-0.5 size-3.5 shrink-0" />
        <span className="min-w-0 break-words">{fallbackError}</span>
      </div>
    )
  }

  const { status, latencyMs, testedAt, errorMessage } = result
  const ok = status.running && !errorMessage

  return (
    <div
      role="status"
      aria-live="polite"
      className={
        ok
          ? 'space-y-2 rounded-md border border-workspace-status-review/30 bg-workspace-status-review/5 px-3 py-2.5 text-2xs'
          : 'space-y-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-2xs'
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium text-foreground">
          {ok ? (
            <CheckCircle2 className="size-3.5 shrink-0 text-workspace-status-review" />
          ) : (
            <XCircle className="size-3.5 shrink-0 text-destructive" />
          )}
          <span>
            {ok
              ? t('settings.aiMemory.testSuccessTitle', 'Connection verified')
              : t('settings.aiMemory.testFailedTitle', 'Connection failed')}
          </span>
          {status.version ? (
            <Badge variant="secondary">
              <span className="font-mono text-3xs">{status.version}</span>
            </Badge>
          ) : null}
        </div>
        <span className="font-mono text-3xs text-muted-foreground tabular-nums">
          {t('settings.aiMemory.testTiming', '{{ms}} ms · {{time}}', {
            ms: latencyMs,
            time: testedAt
          })}
        </span>
      </div>

      {ok ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
          {status.serverUrl ? <span className="font-mono">{status.serverUrl}</span> : null}
          <span>
            {t('settings.aiMemory.testProjectCount', '{{count}} projects', {
              count: status.projectCount ?? 0
            })}
          </span>
          {status.pageCount !== undefined ? (
            <span>
              {t('settings.aiMemory.testPageCount', '{{count}} pages', {
                count: status.pageCount
              })}
            </span>
          ) : null}
          <span className="inline-flex items-center gap-1">
            <Terminal className="size-3" />
            {status.installed
              ? t('settings.aiMemory.cliDetected', 'CLI binary detected')
              : t('settings.aiMemory.cliMissing', 'CLI binary not found')}
          </span>
        </div>
      ) : (
        <p className="break-words text-destructive">
          {errorMessage ??
            status.error ??
            t('settings.aiMemory.unreachable', 'Server is unreachable.')}
        </p>
      )}
    </div>
  )
}
