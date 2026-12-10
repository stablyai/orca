// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import type { TerminalPaneLayoutController } from '../persistence/use-terminal-pane-layout-persistence'
import { useTerminalPaneLayoutBindings } from './use-terminal-pane-layout-bindings'

afterEach(cleanup)

it('clearing a binding the layout never held writes the layout only on switch-off', () => {
  const setTabLayout = vi.fn()
  const ref = <T,>(current: T) => ({ current })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these fields of the controller.
  const controller = {
    containerRef: ref(null),
    expandedPaneIdRef: ref(null),
    expandedStyleSnapshotRef: ref(new Map()),
    managerRef: ref(null),
    paneTransportsRef: ref(new Map()),
    pendingPaneSizeRefreshFrameIdsRef: ref([]),
    persistLayoutSnapshot: vi.fn(),
    setExpandedPaneId: vi.fn(),
    setTabLayout,
    setTabPaneExpanded: vi.fn(),
    tabId: 'tab-without-layout'
  } as unknown as TerminalPaneLayoutController
  const { result } = renderHook(() => useTerminalPaneLayoutBindings(controller))

  result.current.writePanePtyLayoutBindingForLeaf('leaf-never-bound', null, false)

  // Switch-off keeps main's behavior: the clear materializes an empty layout for the tab.
  expect(setTabLayout).toHaveBeenCalledTimes(ORCA_LAYOUT_OWNER_IS_MAIN ? 0 : 1)
})
