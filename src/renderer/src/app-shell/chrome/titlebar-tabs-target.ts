import { create } from 'zustand'

// The strip can remount independently of the workbench in each window.
export const useTitlebarTabsTarget = create<HTMLDivElement | null>(() => null)

export function bindTitlebarTabsTarget(node: HTMLDivElement | null): void {
  useTitlebarTabsTarget.setState(node, true)
}
