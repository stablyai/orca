import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotToolDetails, BotToolInput } from '../../../src/shared/bot-tools'
import type { Translate } from '../i18n/mobile-i18n'
import type { PhoneMcpServer } from './mcp-server-operations'
import {
  buildRecoveredSecretConfig,
  httpRecoveryHeaderProblem,
  initialHttpRecoveryHeaders,
  MobileMcpSecretSheet
} from './MobileMcpSecretSheet'

vi.mock('react-native', () => {
  const React = require('react')
  const Pressable = ({ children, ...props }: { children?: unknown; [key: string]: unknown }) =>
    React.createElement(
      'Pressable',
      props,
      typeof children === 'function' ? children({ pressed: false }) : children
    )
  return {
    AccessibilityInfo: {
      isReduceMotionEnabled: () => Promise.resolve(false),
      addEventListener: () => ({ remove: () => {} })
    },
    ActivityIndicator: 'ActivityIndicator',
    Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove() {} }) },
    AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
    Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
    Pressable,
    ScrollView: 'ScrollView',
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    Text: 'Text',
    TextInput: 'TextInput',
    View: 'View',
    useColorScheme: () => 'dark'
  }
})
vi.mock('react-native-safe-area-context', () => ({
  SafeAreaView: 'SafeAreaView',
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 })
}))
vi.mock('expo-localization', () => ({ getLocales: () => [], useLocales: () => [] }))
vi.mock('lucide-react-native', () => ({
  Check: 'Check',
  ChevronLeft: 'ChevronLeft',
  ChevronRight: 'ChevronRight',
  Plus: 'Plus'
}))
vi.mock('../components/bottom-drawer/BottomDrawer', () => ({
  BottomDrawer: ({ visible, children }: { visible: boolean; children?: unknown }) =>
    visible ? children : null
}))
vi.mock('../navigation/use-back-claim', () => ({ useBackClaim: () => {} }))
const plainT: Translate = (_key, fallback, vars) =>
  (fallback ?? '').replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(vars?.[name] ?? ''))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => plainT
}))

const customHttpServer: PhoneMcpServer = {
  id: 'srv-1',
  name: 'acme',
  transport: 'http',
  remote: false,
  detail: 'https://mcp.acme.example/v1',
  agentsOff: [],
  workspaces: { later: true, on: [], off: [] },
  sharedProcess: false,
  signIn: { state: 'lost', unreadable: true }
}

const unreadableHttpDetails: BotToolDetails = {
  version: 'v1',
  server: {
    name: 'acme',
    url: 'https://mcp.acme.example/v1',
    transport: 'http',
    // Host returns [] when the sealed credential envelope cannot be decrypted.
    headers: []
  }
}

describe('MobileMcpSecretSheet multi-header HTTP recovery', () => {
  let renderer: ReactTestRenderer | null = null

  afterEach(async () => {
    if (renderer) {
      await act(async () => {
        renderer?.unmount()
      })
      renderer = null
    }
  })

  it('lets the user enter multiple headers when unreadable HTTP details return empty headers', async () => {
    const saved: BotToolInput[] = []
    await act(async () => {
      renderer = create(
        createElement(MobileMcpSecretSheet, {
          server: customHttpServer,
          details: unreadableHttpDetails,
          initialKey: '',
          onClose: () => {},
          onSave: (config) => saved.push(config)
        })
      )
    })

    const findPressableByText = (label: string) =>
      renderer!.root
        .findAll((node) => String(node.type) === 'Pressable')
        .find(
          (node) =>
            node.props.accessibilityLabel === label ||
            node
              .findAll((child) => String(child.type) === 'Text')
              .some((text) => text.children.join('') === label)
        )

    const addHeader = async (name: string, value: string) => {
      const addRow = findPressableByText('Add header')
      if (!addRow) {
        throw new Error(`Add header not found in tree: ${JSON.stringify(renderer!.toJSON())}`)
      }
      await act(async () => {
        addRow.props.onPress()
      })
      const inputs = renderer!.root.findAll((node) => String(node.type) === 'TextInput')
      expect(inputs).toHaveLength(2)
      await act(async () => {
        inputs[0]!.props.onChangeText(name)
      })
      await act(async () => {
        renderer!.root
          .findAll((node) => String(node.type) === 'TextInput')[1]!
          .props.onChangeText(value)
      })
      const doneButton = findPressableByText('Done')
      expect(doneButton).toBeDefined()
      await act(async () => {
        doneButton!.props.onPress()
      })
    }

    await addHeader('Authorization', 'Bearer tok-1')
    await addHeader('X-Tenant-Id', 'tenant-42')

    const saveButton = findPressableByText('Save')
    expect(saveButton).toBeDefined()
    expect(saveButton!.props.disabled).toBeFalsy()
    await act(async () => {
      saveButton!.props.onPress()
    })

    expect(saved).toEqual([
      {
        name: 'acme',
        url: 'https://mcp.acme.example/v1',
        transport: 'http',
        headers: [
          { key: 'Authorization', value: 'Bearer tok-1' },
          { key: 'X-Tenant-Id', value: 'tenant-42' }
        ]
      }
    ])
  })

  it('rejects case-insensitive duplicate headers and preserves catalog preset prefixes', () => {
    const githubServer: PhoneMcpServer = {
      ...customHttpServer,
      name: 'github',
      detail: 'https://api.githubcopilot.com/mcp/'
    }
    const githubDetails: BotToolDetails = {
      version: 'v1',
      server: {
        name: 'github',
        url: 'https://api.githubcopilot.com/mcp/',
        transport: 'http',
        headers: []
      }
    }
    const seeded = initialHttpRecoveryHeaders(githubServer, githubDetails, '')
    expect(seeded.map((h) => ({ key: h.key, prefix: h.prefix }))).toEqual([
      { key: 'Authorization', prefix: 'Bearer ' }
    ])
    expect(httpRecoveryHeaderProblem(seeded, null, 'authorization', 'tok', plainT)).toBe(
      'Each header or environment name must be unique.'
    )
    expect(
      buildRecoveredSecretConfig(githubServer, githubDetails, [
        ['Authorization', 'ghp_abc'],
        ['X-Extra', 'val']
      ])
    ).toEqual({
      name: 'github',
      url: 'https://api.githubcopilot.com/mcp/',
      transport: 'http',
      headers: [
        { key: 'Authorization', value: 'Bearer ghp_abc' },
        { key: 'X-Extra', value: 'val' }
      ]
    })
  })
})
