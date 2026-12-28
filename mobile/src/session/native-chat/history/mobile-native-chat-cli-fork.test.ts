import { describe, expect, it } from 'vitest'
import { RUNTIME_CAPABILITIES } from '../../../../../src/shared/remote-runtime/protocol/protocol-version'
import { hostSupportsMobileChatFork } from '../../../terminal/session/creation/mobile-chat-fork-create-feedback'
import { canOfferMobileNativeChatCliFork } from './mobile-native-chat-cli-fork'

describe('mobile native chat CLI fork capabilities', () => {
  it('gates Muse CLI forks on session.tabs.chat-fork-cli.muse.v1 while keeping older hosts working for other agents', () => {
    const olderHost = ['session.tabs.chat-fork-cli.v1']
    const museCapableHost = ['session.tabs.chat-fork-cli.v1', 'session.tabs.chat-fork-cli.muse.v1']

    expect(
      canOfferMobileNativeChatCliFork({
        agent: 'muse',
        hostCapabilities: olderHost,
        workspaceOnPairedHost: true
      })
    ).toBe(false)
    expect(hostSupportsMobileChatFork(olderHost, 'muse')).toBe(false)

    expect(
      canOfferMobileNativeChatCliFork({
        agent: 'claude',
        hostCapabilities: olderHost,
        workspaceOnPairedHost: true
      })
    ).toBe(true)
    expect(hostSupportsMobileChatFork(olderHost, 'codex')).toBe(true)

    expect(
      canOfferMobileNativeChatCliFork({
        agent: 'muse',
        hostCapabilities: museCapableHost,
        workspaceOnPairedHost: true
      })
    ).toBe(true)
    expect(hostSupportsMobileChatFork(museCapableHost, 'muse')).toBe(true)
    expect(
      canOfferMobileNativeChatCliFork({
        agent: 'muse',
        hostCapabilities: RUNTIME_CAPABILITIES,
        workspaceOnPairedHost: true
      })
    ).toBe(true)

    expect(
      canOfferMobileNativeChatCliFork({
        agent: 'muse',
        hostCapabilities: ['session.tabs.chat-fork-cli.muse.v1'],
        workspaceOnPairedHost: true
      })
    ).toBe(false)
    expect(hostSupportsMobileChatFork(['session.tabs.chat-fork-cli.muse.v1'], 'muse')).toBe(false)
  })
})
