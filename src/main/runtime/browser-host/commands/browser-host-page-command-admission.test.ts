import { describe, expect, it, vi } from 'vitest'
import {
  BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY,
  BROWSER_CLIENT_EXPECT_URL_HOST_CAPABILITY,
  BROWSER_CLIENT_MOUSE_CLICK_EXPECT_URL_HOST_CAPABILITY,
  BROWSER_CLIENT_PAGE_EMULATION_HOST_CAPABILITY
} from '#shared/browser/client-hosting/browser-client-automation-protocol'
import { BROWSER_CLIENT_FILE_CHANNEL_HOST_CAPABILITY } from '#shared/browser/client-hosting/browser-client-file-channel-protocol'
import type { BrowserClientHostCommandEvent } from '#shared/browser/client-hosting/browser-client-host-protocol'
import {
  BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY,
  BROWSER_CLIENT_PAGE_LAZY_INITIALIZATION_CAPABILITY
} from '#shared/browser/client-hosting/browser-client-host-protocol'
import { BROWSER_CLIENT_PROFILE_SWITCH_CAPABILITY } from '#shared/browser/client-hosting/browser-client-profile-switch-protocol'
import { BrowserError } from '../../../browser/browser-error'
import type { BrowserHostLease } from '../leases/browser-host-lease-records'
import { assertBrowserHostPageCommandAdmission } from './browser-host-page-command-admission'

const LEGACY_CAPABILITIES = [
  'webview',
  BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY,
  BROWSER_CLIENT_PAGE_LAZY_INITIALIZATION_CAPABILITY,
  BROWSER_CLIENT_PROFILE_SWITCH_CAPABILITY,
  BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY,
  BROWSER_CLIENT_EXPECT_URL_HOST_CAPABILITY,
  BROWSER_CLIENT_MOUSE_CLICK_EXPECT_URL_HOST_CAPABILITY,
  BROWSER_CLIENT_FILE_CHANNEL_HOST_CAPABILITY
] as const

const UPDATED_CAPABILITIES = [
  ...LEGACY_CAPABILITIES,
  BROWSER_CLIENT_PAGE_EMULATION_HOST_CAPABILITY
] as const

function makeLease(hostCapabilities: readonly string[]): BrowserHostLease {
  return {
    authorityRuntimeId: 'runtime-1',
    authorityEpoch: 'epoch-1',
    browserHostClientId: 'desktop-1',
    browserHostGeneration: 1,
    connectionId: 'conn-1',
    pairedDeviceId: 'device-1',
    hostCapabilities,
    pageCommandProtocolVersion: 1,
    pageInventoryProtocolVersion: 1,
    pageReconciliationProtocolVersion: 1,
    leaseReconnectProtocolVersion: 1,
    fileChannelProtocolVersion: 1
  }
}

function automationCommand(
  method: 'browser.setMedia' | 'browser.setTimezone',
  params: Record<string, unknown>
): BrowserClientHostCommandEvent['command'] {
  return {
    type: 'automation',
    method,
    params,
    agent: true
  }
}

describe('assertBrowserHostPageCommandAdmission page-emulation capability gate', () => {
  it('rejects browser.setTimezone and extended browser.setMedia before delivery on older client hosts', () => {
    const legacyLease = makeLease(LEGACY_CAPABILITIES)
    const requireExecutionHost = vi.fn()

    const blockedCommands: BrowserClientHostCommandEvent['command'][] = [
      automationCommand('browser.setTimezone', { timezone: 'America/Los_Angeles' }),
      automationCommand('browser.setTimezone', { reset: true }),
      automationCommand('browser.setMedia', { forcedColors: 'active' }),
      automationCommand('browser.setMedia', { forcedColors: 'none' }),
      automationCommand('browser.setMedia', { forcedColors: 'reset' }),
      automationCommand('browser.setMedia', { reset: true }),
      automationCommand('browser.setMedia', { colorScheme: 'reset' }),
      automationCommand('browser.setMedia', { reducedMotion: 'reset' }),
      automationCommand('browser.setMedia', { colorScheme: 'dark', forcedColors: 'active' })
    ]

    for (const command of blockedCommands) {
      let thrown: unknown
      try {
        assertBrowserHostPageCommandAdmission(legacyLease, command, requireExecutionHost)
      } catch (error) {
        thrown = error
      }
      expect(thrown).toBeInstanceOf(BrowserError)
      expect(thrown).toMatchObject({ code: 'browser_command_unavailable' })
    }
  })

  it('keeps legacy browser.setMedia backward-compatible on older client hosts', () => {
    const legacyLease = makeLease(LEGACY_CAPABILITIES)
    const requireExecutionHost = vi.fn()

    for (const params of [
      { colorScheme: 'dark' },
      { colorScheme: 'light' },
      { reducedMotion: 'reduce' },
      { reducedMotion: 'no-preference' },
      { colorScheme: 'dark', reducedMotion: 'reduce' },
      {}
    ]) {
      expect(() =>
        assertBrowserHostPageCommandAdmission(
          legacyLease,
          automationCommand('browser.setMedia', params),
          requireExecutionHost
        )
      ).not.toThrow()
    }
  })

  it('admits browser.setTimezone and extended browser.setMedia on updated client hosts', () => {
    const updatedLease = makeLease(UPDATED_CAPABILITIES)
    const requireExecutionHost = vi.fn()

    for (const command of [
      automationCommand('browser.setTimezone', { timezone: 'America/Los_Angeles' }),
      automationCommand('browser.setTimezone', { reset: true }),
      automationCommand('browser.setMedia', { forcedColors: 'active' }),
      automationCommand('browser.setMedia', { forcedColors: 'reset' }),
      automationCommand('browser.setMedia', { reset: true }),
      automationCommand('browser.setMedia', { colorScheme: 'reset' }),
      automationCommand('browser.setMedia', { colorScheme: 'dark' })
    ]) {
      expect(() =>
        assertBrowserHostPageCommandAdmission(updatedLease, command, requireExecutionHost)
      ).not.toThrow()
    }
  })
})
