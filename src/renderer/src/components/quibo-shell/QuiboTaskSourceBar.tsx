import type React from 'react'
import { Factory } from 'lucide-react'
import { NotionIcon } from '@/components/icons/NotionIcon'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { relativeAge } from './quibo-relative-age'

export type QuiboTaskSource = {
  id: 'notion' | 'engine'
  /** The Notion database; the engine has one list only. */
  detail: string | null
  state:
    | { kind: 'syncing' }
    | { kind: 'synced'; at: string | null }
    | { kind: 'error' }
    | { kind: 'no-database' }
    | { kind: 'unknown' }
}

function stateText({ state }: QuiboTaskSource, t: Translate): string {
  switch (state.kind) {
    case 'syncing':
      return t('quibo.shell.tasks.sourceSyncing', 'Syncing…')
    case 'synced':
      return state.at
        ? t('quibo.shell.tasks.sourceSynced', 'Synced {{age}}', { age: relativeAge(t, state.at) })
        : t('quibo.shell.tasks.sourceConnected', 'Connected')
    case 'error':
      return t('quibo.shell.tasks.sourceError', 'Could not sync')
    case 'no-database':
      return t('quibo.shell.tasks.sourceNoDatabase', 'No database chosen')
    case 'unknown':
      return t('quibo.shell.tasks.sourceUnknown', 'Could not check the connection')
  }
}

/** Where the tickets below come from and how fresh they are. */
export function QuiboTaskSourceBar({
  organisationName,
  sources,
  onOpenIntegrations
}: {
  organisationName: string
  sources: readonly QuiboTaskSource[]
  onOpenIntegrations: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <section
      aria-label={t('quibo.shell.tasks.sources', 'Ticket sources')}
      data-testid="quibo-tasks-sources"
      className="flex flex-none flex-wrap items-center gap-x-4 gap-y-1 border-b border-border/50 px-3 py-1.5 text-xs"
    >
      <span className="max-w-full truncate font-medium text-foreground">{organisationName}</span>
      {sources.map((source) => {
        const { id, detail, state } = source
        const failed = state.kind === 'error' || state.kind === 'unknown'
        return (
          <div
            key={id}
            data-source={id}
            data-state={state.kind}
            className="flex min-w-0 items-center gap-1.5 text-muted-foreground"
          >
            {id === 'notion' ? (
              <NotionIcon className="size-3.5 shrink-0" />
            ) : (
              <Factory className="size-3.5 shrink-0" aria-hidden />
            )}
            <span className="shrink-0 text-foreground">
              {id === 'notion'
                ? t('quibo.shell.tasks.sourceNotion', 'Notion')
                : t('quibo.shell.tasks.sourceEngine', 'Quibo Engine')}
            </span>
            {detail ? <span className="max-w-40 truncate">{detail}</span> : null}
            {state.kind === 'syncing' ? <LoadingSpinner className="size-3" /> : null}
            <span className={failed ? 'text-destructive' : undefined}>{stateText(source, t)}</span>
            {failed && id === 'notion' ? (
              <Button type="button" variant="link" size="inlineText" onClick={onOpenIntegrations}>
                {t('quibo.shell.tasks.openIntegrations', 'Open Integrations')}
              </Button>
            ) : null}
          </div>
        )
      })}
    </section>
  )
}
