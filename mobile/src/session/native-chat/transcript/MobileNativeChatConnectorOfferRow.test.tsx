import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { PhoneBot } from '../../../bots/host-bots-operations'

const mockState = vi.hoisted((): { bot: PhoneBot | null } => ({
  bot: null
}))

vi.mock('react-native', async () => {
  const { createElement: h } = await import('react')
  return {
    Pressable: ({ children, ...props }: { children?: unknown }) =>
      h(
        'Pressable',
        props,
        typeof children === 'function' ? children({ pressed: false }) : children
      ),
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    Text: 'Text',
    View: 'View'
  }
})

vi.mock('lucide-react-native', () => ({
  Check: () => null
}))

vi.mock('../../../bots/host-bot-store', () => ({
  useHostBotById: () => mockState.bot,
  useHostBotsEntry: () => ({ connectorStatus: 'ok' })
}))

vi.mock('../../../bots/bot-item-open', () => ({
  useBotPanelOpener: () => ({ open: () => {} })
}))

vi.mock('./bot-cards/mobile-bot-card-host', () => ({
  useMobileBotCardHost: () => ({ client: null, hostKey: 'local', hostLabel: 'Mac' })
}))

vi.mock('./bot-cards/use-mobile-bot-offer-answer', () => ({
  useMobileBotOfferAnswer: () => ({ dismissed: false, ready: true, error: null, dismiss: () => {} })
}))

vi.mock('../../../bots/MobileConnectorSourceIcon', () => ({
  MobileConnectorLogo: () => null
}))

vi.mock('../../../bots/connectors/MobileGhSignedOutLine', () => ({
  MobileGhSignedOutLine: () => null
}))

vi.mock('../../../bots/connectors/use-phone-connector-account', () => ({
  usePhoneGitHubAccount: () => ({ view: { status: 'loading' } })
}))

vi.mock('../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string, params?: Record<string, string>) =>
    params ? fallback.replace(/\{\{(\w+)\}\}/g, (_, k: string) => params[k] ?? '') : fallback
}))

vi.mock('../../../theme/themed-styles', () => ({
  themedStyleSheet: (factory: (colors: Record<string, string>) => unknown) => factory,
  useThemedStyles: (sheet: (colors: Record<string, string>) => unknown) =>
    sheet({ textMuted: '#888', statusRed: '#f00', surface: '#111', border: '#222', text: '#fff' })
}))

vi.mock('../../../theme/use-mobile-color-scheme', () => ({
  useMobileColors: () => ({ textMuted: '#888', statusRed: '#f00' })
}))

vi.mock('./bot-cards/MobileBotCardFrame', async () => {
  const { createElement: h } = await import('react')
  return {
    MobileBotCardFrame: ({ title, children }: { title?: string; children?: React.ReactNode }) =>
      h('Frame', null, title ? h('Text', null, title) : null, children),
    MobileBotCardActions: ({ children }: { children?: React.ReactNode }) =>
      h('Actions', null, children),
    MobileBotCardMeta: ({ children }: { children?: React.ReactNode }) => h('Meta', null, children)
  }
})

vi.mock('./notices/MobileNativeChatNoticePill', async () => {
  const { createElement: h } = await import('react')
  return {
    MobileNativeChatNoticePill: ({ label }: { label: string }) => h('Pill', { label }, label)
  }
})

const { connectorOfferConnected, MobileNativeChatConnectorOfferRow } =
  await import('./MobileNativeChatConnectorOfferRow')

const connectedBot: PhoneBot = {
  id: 'agent-1',
  name: 'Scout',
  folder: 'scout',
  folderWorkspaceId: 'fw-scout',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: { appId: 'A_ACME', teamId: 'T_ACME' },
  linear: { workspaceId: 'L_ACME', workspaceName: 'Acme Inc', urlKey: 'acme' },
  linearWorkspaces: [{ workspaceId: 'L_ACME', workspaceName: 'Acme Inc', urlKey: 'acme' }],
  github: {},
  chatSessionId: null
}

function collectText(renderer: ReactTestRenderer): string[] {
  const texts: string[] = []
  const walk = (node: unknown): void => {
    if (typeof node === 'string') {
      texts.push(node)
      return
    }
    if (Array.isArray(node)) {
      node.forEach(walk)
      return
    }
    if (node && typeof node === 'object' && 'children' in node) {
      walk(node.children)
    }
  }
  walk(renderer.toJSON())
  return texts
}

describe('MobileNativeChatConnectorOfferRow', () => {
  it('resolves legacy Slack and Linear workspace cards as Connected with Add another workspace, keeping GitHub scoped', () => {
    expect(
      connectorOfferConnected(connectedBot, {
        botId: connectedBot.id,
        source: 'slack',
        workspace: 'acmegroup'
      })
    ).toBe(true)
    expect(
      connectorOfferConnected(connectedBot, {
        botId: connectedBot.id,
        source: 'linear',
        workspace: 'acme'
      })
    ).toBe(true)
    expect(
      connectorOfferConnected(connectedBot, {
        botId: connectedBot.id,
        source: 'github',
        workspace: 'other-org'
      })
    ).toBe(false)

    mockState.bot = connectedBot

    const renderOffer = (offer: { source: 'slack' | 'linear' | 'github'; workspace?: string }) => {
      let renderer!: ReactTestRenderer
      act(() => {
        renderer = create(
          createElement(MobileNativeChatConnectorOfferRow, {
            offer: { botId: connectedBot.id, ...offer },
            cardId: `card-${offer.source}`,
            fontScale: 1
          })
        )
      })
      const text = collectText(renderer)
      act(() => renderer.unmount())
      return text
    }

    const slackText = renderOffer({ source: 'slack', workspace: 'acmegroup' })
    expect(slackText).toContain('Slack')
    expect(slackText).not.toContain('Slack · acmegroup')
    expect(slackText).toContain('Connected')
    expect(slackText).toContain('Add another workspace')
    expect(slackText).not.toContain('Add workspace')

    const linearText = renderOffer({ source: 'linear', workspace: 'acme' })
    expect(linearText).toContain('Linear')
    expect(linearText).not.toContain('Linear · acme')
    expect(linearText).toContain('Connected')
    expect(linearText).toContain('Add another workspace')
    expect(linearText).not.toContain('Add workspace')

    const githubText = renderOffer({ source: 'github', workspace: 'other-org' })
    expect(githubText).toContain('GitHub · other-org')
    expect(githubText).not.toContain('Connected')
    expect(githubText).toContain('Add org')
  })
})
