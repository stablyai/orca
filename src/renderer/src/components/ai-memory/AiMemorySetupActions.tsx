import { useState } from 'react'
import { Download, Loader2, Play, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import type {
  AiMemoryBootstrapSnapshot,
  AiMemorySetupAction,
  AiMemoryStatus
} from '../../../../shared/ai-memory/ai-memory-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { runAiMemorySetup } from '@/runtime/ai-memory/ai-memory-client'
import { invalidateAiMemoryAvailability } from '@/components/right-sidebar/ai-memory/use-ai-memory-availability'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'

export function AiMemorySetupActions({
  target,
  status,
  compact = false,
  onCompleted
}: {
  target: RuntimeClientTarget
  status?: AiMemoryStatus | null
  compact?: boolean
  onCompleted: (snapshot: AiMemoryBootstrapSnapshot) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [runningAction, setRunningAction] = useState<AiMemorySetupAction | null>(null)
  const [lastOutput, setLastOutput] = useState<string | null>(null)
  const [lastOk, setLastOk] = useState<boolean | null>(null)

  const installed = status?.installed === true
  const running = status?.running === true
  const size = compact ? 'xs' : 'sm'

  const handleRun = async (action: AiMemorySetupAction): Promise<void> => {
    setRunningAction(action)
    setLastOutput(null)
    setLastOk(null)
    try {
      const result = await runAiMemorySetup(target, action)
      setLastOk(result.ok)
      setLastOutput(result.output ?? result.message)
      invalidateAiMemoryAvailability(target)
      onCompleted(result.snapshot)
      if (result.ok) {
        toast.success(result.message)
      } else {
        toast.error(result.message)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setLastOk(false)
      setLastOutput(message)
      toast.error(message)
    }
    setRunningAction(null)
  }

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-center gap-2">
        {!installed ? (
          <>
            <Button
              type="button"
              size={size}
              disabled={runningAction !== null}
              onClick={() => void handleRun('install-and-setup')}
            >
              {runningAction === 'install-and-setup' ? (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              ) : (
                <Sparkles className="mr-1.5 size-3.5" />
              )}
              {runningAction === 'install-and-setup'
                ? t('aiMemory.setup.installingAndSettingUp', 'Installing & setting up...')
                : t('aiMemory.setup.installAndSetup', 'Install & Set Up AI Memory')}
            </Button>
            {!compact ? (
              <Button
                type="button"
                size={size}
                variant="outline"
                disabled={runningAction !== null}
                onClick={() => void handleRun('install')}
              >
                {runningAction === 'install' ? (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                ) : (
                  <Download className="mr-1.5 size-3.5" />
                )}
                {t('aiMemory.setup.installBinaryOnly', 'Install binary only')}
              </Button>
            ) : null}
          </>
        ) : !running ? (
          <Button
            type="button"
            size={size}
            disabled={runningAction !== null}
            onClick={() => void handleRun('setup')}
          >
            {runningAction === 'setup' ? (
              <Loader2 className="mr-1.5 size-3.5 animate-spin" />
            ) : (
              <Play className="mr-1.5 size-3.5" />
            )}
            {runningAction === 'setup'
              ? t('aiMemory.setup.runningSetup', 'Running setup...')
              : t('aiMemory.setup.runSetup', 'Run Setup & Start Server')}
          </Button>
        ) : (
          <>
            <Button
              type="button"
              size={size}
              variant="outline"
              disabled={runningAction !== null}
              onClick={() => void handleRun('setup')}
            >
              {runningAction === 'setup' ? (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              ) : (
                <Play className="mr-1.5 size-3.5" />
              )}
              {t('aiMemory.setup.rerunSetup', 'Re-run setup')}
            </Button>
            <Button
              type="button"
              size={size}
              variant="outline"
              disabled={runningAction !== null}
              onClick={() => void handleRun('install')}
            >
              {runningAction === 'install' ? (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              ) : (
                <Download className="mr-1.5 size-3.5" />
              )}
              {t('aiMemory.setup.updateBinary', 'Update binary')}
            </Button>
          </>
        )}
      </div>

      {lastOutput ? (
        <pre
          className={
            lastOk === false
              ? 'scrollbar-sleek max-h-40 overflow-auto rounded-md border border-destructive/30 bg-destructive/5 p-2.5 text-left font-mono text-3xs whitespace-pre-wrap break-words text-destructive'
              : 'scrollbar-sleek max-h-40 overflow-auto rounded-md border border-border bg-muted/40 p-2.5 text-left font-mono text-3xs whitespace-pre-wrap break-words text-muted-foreground'
          }
        >
          {lastOutput}
        </pre>
      ) : null}
    </div>
  )
}
