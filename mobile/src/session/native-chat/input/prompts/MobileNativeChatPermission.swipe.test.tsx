import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { documentQueryClient } from '../../../../test-support/rpc-recording/react-mounting/hook-mount'
import { MobileNativeChatPermission } from './MobileNativeChatPermission'

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  Text: 'Text',
  View: 'View',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  PanResponder: { create: (handlers: unknown) => ({ panHandlers: handlers }) },
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  Linking: { openURL: () => Promise.resolve() }
}))
vi.mock('lucide-react-native', () => ({
  ChevronDown: 'ChevronDown',
  ShieldQuestion: 'ShieldQuestion'
}))
vi.mock('../../../../components/controls/MobilePendingButton', () => ({
  MobilePendingButton: 'MobilePendingButton'
}))
vi.mock('../../transcript/message-content/MobileNativeChatMarkdown', () => ({
  MobileNativeChatMarkdown: 'MobileNativeChatMarkdown'
}))
vi.mock('./MobileNativeChatUrlRequest', () => ({
  MobileNativeChatUrlTarget: 'MobileNativeChatUrlTarget',
  canOpenUrlRequestPage: () => false,
  openUrlRequestPage: () => {}
}))
vi.mock('./MobileNativeChatCardHeaderAction', () => ({
  MobileNativeChatCardHeaderAction: 'MobileNativeChatCardHeaderAction'
}))

it('routes a binary permission swipe to its existing response and ignores a second swipe', async () => {
  const client = documentQueryClient()
  const onRespond = vi.fn(async () => true)
  let tree: ReactTestRenderer | null = null
  try {
    act(() => {
      tree = create(
        client.wrap(
          createElement(MobileNativeChatPermission, {
            swipeSafe: true,
            permission: {
              title: 'Run a command?',
              toolName: 'Shell',
              options: [
                { label: 'Allow', send: 'allow' },
                { label: 'Deny', send: 'deny', declines: true }
              ]
            },
            onRespond
          })
        )
      )
    })
    const swipe = tree!.root.find((node) => node.props.testID === 'binary-swipe-target')
    await act(async () => {
      swipe.props.onPanResponderRelease(null, { dx: 120, dy: 0 })
      swipe.props.onPanResponderRelease(null, { dx: -120, dy: 0 })
    })
    expect(onRespond).toHaveBeenCalledExactlyOnceWith('allow')
  } finally {
    if (tree) {
      act(() => tree!.unmount())
    }
    await client.end()
  }
})

it('keeps a permission with missing request details on its existing buttons', async () => {
  const client = documentQueryClient()
  let tree: ReactTestRenderer | null = null
  try {
    act(() => {
      tree = create(
        client.wrap(
          createElement(MobileNativeChatPermission, {
            swipeSafe: true,
            permission: {
              title: 'Run a command?',
              options: [
                { label: 'Allow', send: 'allow' },
                { label: 'Deny', send: 'deny', declines: true }
              ]
            },
            onRespond: async () => true
          })
        )
      )
    })
    expect(tree!.root.findAll((node) => node.props.testID === 'binary-swipe-target')).toHaveLength(
      0
    )
    expect(
      tree!.root.findAll((node) => node.props.label === 'Allow' || node.props.label === 'Deny')
    ).toHaveLength(2)
  } finally {
    if (tree) {
      act(() => tree!.unmount())
    }
    await client.end()
  }
})

it('does not resend a failed permission swipe or convert it into the opposite answer', async () => {
  const client = documentQueryClient()
  const onRespond = vi.fn(async () => false)
  let tree: ReactTestRenderer | null = null
  try {
    act(() => {
      tree = create(
        client.wrap(
          createElement(MobileNativeChatPermission, {
            swipeSafe: true,
            permission: {
              title: 'Run a command?',
              toolName: 'Shell',
              options: [
                { label: 'Allow', send: 'allow' },
                { label: 'Deny', send: 'deny', declines: true }
              ]
            },
            onRespond
          })
        )
      )
    })
    const swipe = tree!.root.find((node) => node.props.testID === 'binary-swipe-target')
    await act(async () => {
      swipe.props.onPanResponderRelease(null, { dx: -120, dy: 0 })
    })
    await act(async () => {
      swipe.props.onPanResponderRelease(null, { dx: 120, dy: 0 })
    })
    expect(onRespond).toHaveBeenCalledExactlyOnceWith('deny')
  } finally {
    if (tree) {
      act(() => tree!.unmount())
    }
    await client.end()
  }
})
