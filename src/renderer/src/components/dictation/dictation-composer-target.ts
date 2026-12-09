/** The composer the live dictation run inserts into, so only its current draft queues the send. */
let liveComposerTarget: HTMLElement | null = null
let liveComposerDraftScope: string | null = null

export function setLiveDictationComposerTarget(
  root: HTMLElement | null,
  draftScope = root?.dataset.nativeChatComposerScope ?? null
): void {
  liveComposerTarget = root
  liveComposerDraftScope = draftScope
}

export function isLiveDictationComposerTarget(root: HTMLElement | null): boolean {
  return (
    root !== null &&
    liveComposerTarget === root &&
    liveComposerDraftScope === (root.dataset.nativeChatComposerScope ?? null)
  )
}
