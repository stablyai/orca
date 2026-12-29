import { Suspense, useId, useState, useSyncExternalStore } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { CheckoutContentsCue } from '@/components/sparse/CheckoutContentsCue'
import type { SparsePresetDraft } from '@/components/sparse/SparseCheckoutPresetDraftForm'
import type { SparsePresetDraftState } from '@/components/sparse/sparse-preset-draft'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError } from '@/components/ui/dialog-parts'
import { useSparseCheckout } from '@/hooks/composer-state/workspace-target/use-sparse-checkout'
import { useTranslate } from '@/i18n/use-translate'
import {
  getCheckoutFoldersRequest,
  setCheckoutFoldersRequest,
  subscribeCheckoutFoldersRequest,
  type CheckoutFoldersRequest
} from '@/lib/workspace/creation/checkout-folders-request'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import { useAppStoreKey } from '@/store/use-app-store-keys'

const SparseCheckoutPresetSelect = lazyWithRetry(
  () => import('@/components/sparse/SparseCheckoutPresetSelect'),
  { reloadKey: 'sparse-checkout-preset-select' }
)

/** Runs a timed-out create again with other folders, keeping everything else it was given. */
export function CheckoutFoldersDialog(): React.JSX.Element | null {
  const request = useSyncExternalStore(subscribeCheckoutFoldersRequest, getCheckoutFoldersRequest)
  return request ? <CheckoutFoldersForm request={request} /> : null
}

function CheckoutFoldersForm({ request }: { request: CheckoutFoldersRequest }): React.JSX.Element {
  const t = useTranslate()
  const checkoutLabelId = useId()
  const { repoId, hostId, sparseCheckout } = request
  const connectionId = useAppStoreKey(
    'repos',
    (repos) => repos.find((repo) => repoMatchesHostIdentity(repo, repoId, hostId))?.connectionId
  )
  const sparse = useSparseCheckout({
    initial: sparseCheckout?.presetId
      ? { presetId: sparseCheckout.presetId, directories: sparseCheckout.directories.join('\n') }
      : undefined,
    enabled: true,
    repoId,
    executionHostId: hostId,
    connectionId,
    isGit: true
  })
  const [draft, setDraft] = useState<SparsePresetDraft | null>(null)
  // Full is what just timed out, so Create waits for a choice, even of Full.
  const [chosen, setChosen] = useState(false)
  const [draftState, setDraftState] = useState<SparsePresetDraftState>('idle')
  const close = (): void => setCheckoutFoldersRequest(null)
  const details = [
    [t('auto.components.NewWorkspaceComposerCard.2688050e4b', 'Name'), request.name],
    [t('startPage.startFrom', 'Start from'), request.baseBranch],
    [t('aiVault.prompt', 'Prompt'), request.prompt]
  ]

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : close())}>
      <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.NewWorkspaceComposerModal.createWorktree', 'Create worktree')}
          </DialogTitle>
        </DialogHeader>
        <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-2 gap-y-2.5 text-[13px] leading-5">
          {details.map(([label, value]) =>
            value ? (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="line-clamp-3 [overflow-wrap:anywhere]">{value}</dd>
              </div>
            ) : null
          )}
          <dt id={checkoutLabelId} className="pt-1 text-muted-foreground">
            {t('auto.components.NewWorkspaceComposerCard.checkout', 'Checkout')}
          </dt>
          <dd className="min-h-7 space-y-1">
            <Suspense fallback={null}>
              <SparseCheckoutPresetSelect
                repoId={repoId}
                hostId={hostId}
                presets={sparse.presets}
                selectedPresetId={sparse.selectedPresetId}
                onSelectPreset={(preset) => {
                  sparse.select(preset)
                  setChosen(true)
                }}
                draft={draft}
                onDraftChange={setDraft}
                onDraftStateChange={setDraftState}
                labelId={checkoutLabelId}
                compact
              />
            </Suspense>
            <CheckoutContentsCue
              contents={sparse.request ? 'folders' : chosen ? 'wholeProject' : 'unchosen'}
            />
          </dd>
        </dl>
        {sparse.error ? <DialogError>{sparse.error}</DialogError> : null}
        <DialogFooter>
          <DialogCancel />
          <Button
            type="button"
            size="sm"
            disabled={!chosen || sparse.error !== null || draftState === 'unsaved'}
            onClick={() => {
              close()
              request.onCreate(sparse.request)
            }}
          >
            {t('auto.components.NewWorkspaceComposerFooter.create', 'Create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
