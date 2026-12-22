import { ShieldAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { TspRichText } from './TspRichText'
import { keepTerminalFocus } from './tsp-click-action'
import { useTspDispatch } from './tsp-render-context'
import type { TspToolAsk, TspToolView } from './tsp-tool-props'
import { useTspLocalOverride } from './use-tsp-local-override'
import { useTranslate } from '@/i18n/use-translate'

/** The permission ask on a call: Deny / Always / Allow, each sending its action with the chosen scope. */
export function TspToolApproval({
  id,
  ask,
  confirm
}: {
  id: string
  ask: TspToolAsk
  confirm: TspToolView['confirm']
}): React.JSX.Element {
  const t = useTranslate()
  const dispatch = useTspDispatch()
  const programScope = ask.scope ?? ask.scopes[0]?.id
  const [picked, setScope] = useTspLocalOverride(programScope)
  // A pick the program has since dropped from `scopes` falls back to its default.
  const scope = ask.scopes.some((entry) => entry.id === picked) ? picked : programScope
  const strip = confirm === 'strip'
  const send = (act: 'allow' | 'deny' | 'always'): void =>
    dispatch(
      scope === undefined ? { ev: 'action', id, act } : { ev: 'action', id, act, value: scope }
    )
  return (
    <div
      role="group"
      aria-label={t('components.terminal-pane.tsp.tool.approval', 'Approval')}
      className={cn(
        'flex gap-2 border-t border-status-warning-border bg-status-warning-background px-2.5 py-2 text-sm text-chat-foreground',
        strip ? 'flex-wrap items-center' : 'flex-col'
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-1.5">
        <ShieldAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-status-warning-text" />
        <TspRichText spans={ask.text.length > 0 ? ask.text : [{ t: 'Allow this call?' }]} />
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {ask.scopes.length > 1 ? (
          <div
            role="radiogroup"
            aria-label={t('components.terminal-pane.tsp.tool.approvalScope', 'Scope')}
            className="mr-auto flex items-center gap-0.5"
          >
            {ask.scopes.map((entry) => (
              <Button
                key={entry.id}
                type="button"
                role="radio"
                aria-checked={scope === entry.id}
                variant={scope === entry.id ? 'secondary' : 'ghost-muted'}
                size="xs"
                onMouseDown={keepTerminalFocus}
                onClick={() => setScope(entry.id)}
              >
                {entry.label}
              </Button>
            ))}
          </div>
        ) : null}
        {ask.deny ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onMouseDown={keepTerminalFocus}
            onClick={() => send('deny')}
          >
            {ask.deny}
          </Button>
        ) : null}
        {ask.always ? (
          <Button
            type="button"
            variant="secondary"
            size="xs"
            onMouseDown={keepTerminalFocus}
            onClick={() => send('always')}
          >
            {ask.always}
          </Button>
        ) : null}
        {ask.allow ? (
          <Button
            type="button"
            size="xs"
            onMouseDown={keepTerminalFocus}
            onClick={() => send('allow')}
          >
            {ask.allow}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
