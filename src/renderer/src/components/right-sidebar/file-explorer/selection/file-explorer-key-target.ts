import { isEditableTarget } from '@/lib/text-input/focus/editable-target'

/** Targets that must keep native key handling: editable controls and opt-out regions. */
export function shouldIgnoreFileExplorerKeyTarget(target: EventTarget | null): boolean {
  return (
    isEditableTarget(target) ||
    (target instanceof Element &&
      target.closest('[data-ignore-file-explorer-keys="true"]') !== null)
  )
}
