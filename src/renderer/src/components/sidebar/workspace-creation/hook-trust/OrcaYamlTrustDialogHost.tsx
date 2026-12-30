import { useEffect } from 'react'
import { ModalBoundary } from '@/app-shell/root-surfaces/app-root-surface-boundaries'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  isPipelineGateRequest,
  isPipelineTrustRequest,
  showPipelineGate,
  showPipelineTrust
} from '@/runtime/pipelines/pipeline-trust-request'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { PipelineGateDialog } from './PipelineGateDialog'
import { PipelineTrustDialog } from './PipelineTrustDialog'

const OrcaYamlTrustDialog = lazy(() => import('./OrcaYamlTrustDialog'))

/** Mounted at the app root so trust prompts work from Settings and toasts when the sidebar is unmounted. */
export function OrcaYamlTrustDialogHost(): React.JSX.Element | null {
  const open = useAppStoreKey(
    'activeModal',
    (activeModal) => activeModal === 'confirm-orca-yaml-hooks'
  )
  const data = useAppStoreKey('modalData')
  useEffect(() => {
    const unsubscribeTrust = window.api.runtime.onPipelineTrustRequested?.((request) =>
      showPipelineTrust(request)
    )
    const unsubscribeGate = window.api.runtime.onPipelineGateRequested?.((request) =>
      showPipelineGate(request)
    )
    return () => {
      unsubscribeTrust?.()
      unsubscribeGate?.()
    }
  }, [])
  const target: RuntimeClientTarget =
    typeof data.environmentId === 'string'
      ? { kind: 'environment', environmentId: data.environmentId }
      : { kind: 'local' }
  if (open && isPipelineTrustRequest(data.pipelineTrust)) {
    return <PipelineTrustDialog request={data.pipelineTrust} target={target} />
  }
  if (open && isPipelineGateRequest(data.pipelineGate)) {
    return <PipelineGateDialog request={data.pipelineGate} target={target} />
  }
  return open ? (
    <ModalBoundary boundaryId="modal.orca-yaml-trust" resetKey>
      <OrcaYamlTrustDialog />
    </ModalBoundary>
  ) : null
}
