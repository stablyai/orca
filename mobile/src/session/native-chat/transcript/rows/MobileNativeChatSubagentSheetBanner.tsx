export type MobileNativeChatSubagentSheetBannerProps = {
  /** The shown child's open prompt, which the sheet shows read-only and answers only in the parent. */
  waitingPrompt: { kind: 'permission' | 'question' } | null
  childLabel: string
  /** Closes the sheet so the parent's prompt controls are visible. */
  onShowParent: () => void
}

export function MobileNativeChatSubagentSheetBanner(
  _props: MobileNativeChatSubagentSheetBannerProps
): null {
  return null
}
