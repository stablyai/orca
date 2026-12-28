import { Copy, ExternalLink, CircleDashed } from 'lucide-react'
import { toast } from 'sonner'
import type { CnbTaskResult } from '#shared/work-items/cnb-native-tasks'
import { Button } from '@/components/ui/button'
import {
  CHECK_ICON,
  CHECK_COLOR
} from '@/components/right-sidebar/checks-panel/presentation/check-presentation'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useCnbLabels } from '@/lib/work-items/cnb/cnb-task-labels'

export function CnbCommitSha({ sha }: { sha: string }) {
  const label = useCnbLabels()
  return (
    <Button
      variant="ghost"
      size="xs"
      aria-label={`${label('copySha')} · ${sha}`}
      title={sha}
      onClick={() =>
        void window.api.ui.writeClipboardText(sha).then(
          () => toast.success(label('copied')),
          () => toast.error(label('copyFailed'))
        )
      }
    >
      <code>{sha.slice(0, 8)}</code>
      <Copy className="size-3" />
    </Button>
  )
}
function checkState(state?: string) {
  return state === 'error' || state === 'failed'
    ? 'failure'
    : state === 'in_progress'
      ? 'running'
      : state || 'unknownState'
}
function CheckStatus({ state }: { state?: string }) {
  const label = useCnbLabels()
  const key = checkState(state)
  const iconKey = key === 'running' ? 'pending' : key
  const Icon = CHECK_ICON[iconKey] ?? CircleDashed
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-xs">
      <Icon className={`size-3.5 ${CHECK_COLOR[iconKey] ?? 'text-muted-foreground'}`} />
      {label(key)}
    </span>
  )
}
export function CnbCommitChecks({ data }: { data: CnbTaskResult }) {
  const label = useCnbLabels()
  const occurrences = new Map<string, number>()
  const rows = data.entries?.map((entry) => {
    const signature = entry.id ?? JSON.stringify([entry.title, entry.logUrl, entry.body])
    const occurrence = occurrences.get(signature) ?? 0
    occurrences.set(signature, occurrence + 1)
    return { entry, key: `${signature}:${occurrence}` }
  })
  return (
    <section className="mx-auto w-full max-w-5xl">
      {data.checkSummary && (
        <div className="flex flex-wrap items-center gap-3 border-b border-border/60 pb-3">
          {(data.entries?.length !== 1 ||
            checkState(data.entries[0].state) !== checkState(data.checkSummary.state)) && (
            <CheckStatus state={data.checkSummary.state} />
          )}
          {data.checkSummary.sha && <CnbCommitSha sha={data.checkSummary.sha} />}
        </div>
      )}
      {rows?.length ? (
        <ul className="divide-y divide-border/50">
          {rows.map(({ entry, key }) => (
            <li
              key={key}
              className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 px-2 py-2.5"
            >
              <div className="min-w-32 flex-1 [overflow-wrap:anywhere]">
                <p className="text-sm font-medium">{entry.title}</p>
                {entry.body &&
                  !/^(?:success|error|failure|pending)\s*(?:\[[^\]]+\])?$/i.test(entry.body) && (
                    <p className="text-xs text-muted-foreground">{entry.body}</p>
                  )}
              </div>
              <CheckStatus state={entry.state} />
              {entry.duration && (
                <span className="text-xs tabular-nums text-muted-foreground">{entry.duration}</span>
              )}
              {entry.logUrl && /^https?:\/\//i.test(entry.logUrl) && (
                <Button asChild variant="ghost" size="xs">
                  <a
                    href={entry.logUrl}
                    onClick={(e) => {
                      e.preventDefault()
                      openAppHttpLink(entry.logUrl!, { event: e })
                    }}
                  >
                    {label('log')}
                    <ExternalLink className="size-3" />
                  </a>
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="py-6 text-sm text-muted-foreground">{label('emptyChecks')}</p>
      )}
    </section>
  )
}
