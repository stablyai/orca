import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View'
}))
vi.mock('../../../../theme/themed-styles', () => ({
  themedStyleSheet: (build: (colors: object) => object) => build({}),
  useThemedStyles: <T,>(styles: T): T => styles
}))
vi.mock('../../../../theme/use-mobile-color-scheme', () => ({ useMobileColors: () => ({}) }))
vi.mock('../../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../../../../components/bottom-drawer/BottomDrawer', () => ({
  BottomDrawer: ({ children }: { children: ReactNode }) => children
}))
vi.mock('../../../../components/nav-bar/SheetHeader', () => ({ SheetHeader: () => null }))
vi.mock('../../../../components/list/ListGroup', () => ({
  ListGroup: ({ children }: { children: ReactNode }) => createElement('ListGroup', null, children),
  SectionHeader: () => null
}))
vi.mock('../../../../components/controls/MobilePendingButton', () => ({
  MobilePendingButton: () => null
}))
vi.mock('../../../../components/icons/MobileAgentIcon', () => ({ MobileAgentIcon: () => null }))
vi.mock('./MobileNativeChatStopCircle', () => ({
  MobileNativeChatStopCircle: () => null,
  STOP_CIRCLE_SIZE: 28
}))
vi.mock('./MobileNativeChatWorkflowRows', () => ({ MobileNativeChatWorkflowRows: () => null }))
vi.mock('../tasks/MobileNativeChatTaskList', () => ({ MobileNativeChatChecklist: () => null }))
vi.mock('../tasks/BackgroundTaskKindIcon', () => ({ BackgroundTaskKindIcon: () => null }))

import { MobileNativeChatRunningSheet } from './MobileNativeChatRunningSheet'

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

describe('MobileNativeChatRunningSheet', () => {
  it('keeps a clock past an hour on one line, in a column that widens to fit it', () => {
    act(() => {
      renderer = create(
        <MobileNativeChatRunningSheet
          visible
          onAfterClose={() => {}}
          now={36_000_000 + 1_000}
          hostNow={0}
          content={{
            onClose: () => {},
            work: {
              plan: null,
              workflows: [],
              tasks: [],
              finished: [],
              unlisted: false,
              workers: [
                {
                  kind: 'worker',
                  id: 'worker-1',
                  dispatchId: 'dispatch-1',
                  source: 'session-1',
                  name: 'Worker one',
                  title: 'Worker one',
                  model: null,
                  state: 'running',
                  changedAt: null,
                  startedAt: 1_000,
                  reason: null,
                  settlement: null,
                  resultId: null,
                  stoppable: false,
                  ownerActionsAvailable: true
                }
              ]
            },
            stoppingTasks: new Set(),
            stoppingAll: false,
            onStopTask: () => {},
            offersStopAll: false,
            supportsTaskStop: false,
            onOpenWorker: null
          }}
        />
      )
    })

    const time = renderer!.root.find(
      (node) => String(node.type) === 'Text' && typeof node.props.children === 'object'
    )
    expect(time.props.numberOfLines).toBe(1)
    expect(time.props.style).toMatchObject({ minWidth: 48, flexShrink: 0 })
    expect(time.props.style.width).toBeUndefined()
  })
})
