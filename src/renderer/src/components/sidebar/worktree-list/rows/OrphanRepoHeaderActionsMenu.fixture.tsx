import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { OrphanRepoHeaderActionsMenu } from './repo-header-project-actions'

export const headerAction = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-7 items-center justify-end bg-sidebar px-2">
      <OrphanRepoHeaderActionsMenu
        repoId="11111111-2222-3333-4444-555555555555"
        hostId="local"
        label="orphan-checkout"
        onRemoveOrphanProject={async () => undefined}
      />
    </div>
  )
})

export const confirmDialog = defineFixture({
  width: 480,
  interact: async (frame) => {
    await new Promise((resolve) => requestAnimationFrame(resolve))
    const trigger = frame.querySelector<HTMLElement>('[data-orphan-repo-header-action]')
    trigger?.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse' })
    )
    trigger?.dispatchEvent(
      new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'mouse' })
    )
    trigger?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 300))
    const remove = Array.from(
      frame.ownerDocument.querySelectorAll<HTMLElement>('[role="menuitem"]')
    ).find((item) => item.textContent?.includes('Remove orphaned project'))
    remove?.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse' })
    )
    remove?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 500))
  },
  render: () => (
    <div className="flex min-h-24 items-center justify-end bg-sidebar px-2">
      <OrphanRepoHeaderActionsMenu
        repoId="11111111-2222-3333-4444-555555555555"
        hostId="local"
        label="orphan-checkout"
        onRemoveOrphanProject={async () => undefined}
      />
    </div>
  )
})
