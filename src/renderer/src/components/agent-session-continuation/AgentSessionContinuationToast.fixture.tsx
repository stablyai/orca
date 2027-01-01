import { useEffect } from 'react'
import { toast } from 'sonner'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { Toaster } from '../ui/sonner'
import { AgentSessionContinuationToast } from './AgentSessionContinuationToast'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'

function LiveToasterStage({
  agent,
  agentLabel,
  workspaceName
}: {
  agent: TuiAgent
  agentLabel: string
  workspaceName: string
}): React.JSX.Element {
  useEffect(() => {
    const id = toast.custom(
      (toastId) => (
        <AgentSessionContinuationToast
          agent={agent}
          agentLabel={agentLabel}
          workspaceName={workspaceName}
          onOpen={() => toast.dismiss(toastId)}
          onDismiss={() => toast.dismiss(toastId)}
        />
      ),
      {
        duration: Number.POSITIVE_INFINITY,
        dismissible: true,
        closeButton: false,
        unstyled: true
      }
    )
    return () => {
      toast.dismiss(id)
    }
  }, [agent, agentLabel, workspaceName])
  return (
    <div className="relative h-[116px] bg-background">
      <Toaster closeButton toastOptions={{ className: 'font-sans text-sm' }} />
    </div>
  )
}

async function pinToasterInFrame(frame: HTMLElement): Promise<void> {
  const deadline = performance.now() + 3000
  while (!frame.ownerDocument.querySelector('[data-sonner-toast][data-mounted="true"]')) {
    if (performance.now() > deadline) {
      throw new Error('The toast never appeared')
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  const toaster = frame.ownerDocument.querySelector<HTMLElement>('[data-sonner-toaster]')
  if (toaster) {
    Object.assign(toaster.style, {
      position: 'absolute',
      bottom: '28px',
      right: '24px',
      left: 'auto',
      top: 'auto'
    })
  }
  await new Promise((resolve) => setTimeout(resolve, 300))
}

export const longWorkspaceName = defineFixture({
  width: 464,
  render: () => (
    <LiveToasterStage
      agent="antigravity"
      agentLabel="Antigravity"
      workspaceName="auto-daily-docs-refresh-stablyai-orca-run-24-20261231T2300"
    />
  ),
  interact: pinToasterInFrame
})

export const shortWorkspaceName = defineFixture({
  width: 464,
  render: () => <LiveToasterStage agent="claude" agentLabel="Claude" workspaceName="ridgehead-5" />,
  interact: pinToasterInFrame
})
