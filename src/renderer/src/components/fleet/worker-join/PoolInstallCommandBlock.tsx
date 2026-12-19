import { useEffect, useEffectEvent, useState } from 'react'
import { toast } from 'sonner'
import { Check, Copy, Eye, EyeOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { JoinablePool } from '../../../../../shared/orchestration/worker-join/worker-join-contract'
import type { WorkerJoin } from './use-worker-join'
import { copyText } from './worker-join-labels'

/**
 * The pool's helm install command, its single-use links masked. Show mints one link and keeps
 * showing it until copied; Copy copies that one, or mints a fresh one.
 */
export function PoolInstallCommandBlock({
  pool,
  join,
  disabled
}: {
  pool: JoinablePool
  join: WorkerJoin
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [masked, setMasked] = useState<string | null>(null)
  const [revealed, setRevealed] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  // poolKey covers every setting the command renders.
  const poolKey = JSON.stringify(pool)
  const readPreview = useEffectEvent(() => join.readInstallCommandPreview(pool.name))
  useEffect(() => {
    let live = true
    setRevealed(null)
    void readPreview().then((command) => live && setMasked(command))
    return () => {
      live = false
    }
  }, [poolKey])
  const work = (task: () => Promise<void>): void => {
    setBusy(true)
    void task().finally(() => setBusy(false))
  }
  const reveal = (): void =>
    work(async () => {
      if (revealed) {
        setRevealed(null)
        return
      }
      setRevealed(await join.readInstallCommand(pool.name))
    })
  const copy = (): void =>
    work(async () => {
      const command = revealed ?? (await join.readInstallCommand(pool.name))
      if (command === null) {
        return
      }
      if (!(await copyText(command))) {
        toast.error(t('fleet.join.copyFailed', 'Could not reach the clipboard.'))
        return
      }
      // A copied link is spent from the screen's point of view: the next copy mints another.
      setRevealed(null)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
      toast.success(
        t(
          'fleet.join.card.installCopied',
          'Install command copied. Run it where helm reaches the cluster; pods join and show up here.'
        )
      )
    })
  const copyLabel = t('fleet.join.card.copyInstall', 'Copy install command')
  const revealLabel = revealed
    ? t('fleet.join.card.hideLink', 'Hide pool link')
    : t('fleet.join.card.showLink', 'Show pool link')
  return (
    <div
      className="relative rounded-md border border-border bg-muted/40"
      data-fleet-pool-install-command={pool.name}
    >
      <pre className="max-h-48 overflow-auto px-2 py-1.5 pr-16 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all text-foreground scrollbar-sleek">
        {revealed ?? masked ?? '…'}
      </pre>
      <div className="absolute top-1 right-1 flex gap-0.5">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              aria-label={revealLabel}
              aria-pressed={revealed !== null}
              disabled={disabled || busy}
              onClick={reveal}
            >
              {revealed ? <EyeOff /> : <Eye />}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {revealLabel}
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              aria-label={copyLabel}
              disabled={disabled || busy}
              onClick={copy}
            >
              {copied ? <Check className="text-status-success" /> : <Copy />}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {copyLabel}
          </TooltipContent>
        </Tooltip>
      </div>
    </div>
  )
}
