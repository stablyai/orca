import { Plug } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { WorkspacePort } from '../../../../../../shared/workspace/ports/workspace-ports'
import { useWorktreePortRow } from '../details/WorktreeCardPorts'
import {
  HOVER_CARD_LINE,
  HoverCardCopyIcon,
  HoverCardGlyph,
  HoverCardLineAction
} from './hover-card-line'

/** "localhost:5173 vite": a click opens it; copy and Stop show with the pointer or focus. */
export function HoverCardPortLine({
  port,
  runtimeTarget
}: {
  port: WorkspacePort
  runtimeTarget: RuntimeClientTarget
}): React.JSX.Element {
  const t = useTranslate()
  const { processLabel, address, canStop, handleOpen, copyStatus, handleCopy, handleStop } =
    useWorktreePortRow(port, runtimeTarget)
  const shownAddress = address.replace(/^https?:\/\//, '')
  return (
    <div className={HOVER_CARD_LINE}>
      <HoverCardGlyph>
        <Plug className="size-3.5" />
      </HoverCardGlyph>
      <button
        type="button"
        className="min-w-0 flex-1 truncate text-left outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring"
        title={`${shownAddress} ${processLabel}`}
        onClick={handleOpen}
      >
        <span className="underline-offset-2 group-hover/line:underline">{shownAddress}</span>
        <span className="text-muted-foreground"> {processLabel}</span>
      </button>
      <span className="flex h-4 shrink-0 items-center">
        <HoverCardCopyIcon value={address} copied={copyStatus === 'copied'} onCopy={handleCopy} />
        {canStop ? (
          <HoverCardLineAction>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-5"
              aria-label={t('sidebar.hoverCard.stopNamedPort', 'Stop {{name}}', {
                name: shownAddress
              })}
              onClick={handleStop}
            >
              {t('sidebar.hoverCard.stopPort', 'Stop')}
            </Button>
          </HoverCardLineAction>
        ) : null}
      </span>
    </div>
  )
}
