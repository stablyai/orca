import { afterEach, describe, expect, it } from 'vitest'
import type { RuntimeMobileSessionBrowserTab } from '../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import {
  setRuntimeBrowserCommandsFactory,
  type RuntimeBrowserCommandsFactory
} from '../runtime/browser/installation/runtime-browser-commands-factory'
import { InvalidArgumentError } from '../runtime/rpc/core'
import {
  requireSetupPageInAgentWorkspace,
  setOwnBrowserPageWorkspace
} from './google-setup-page-binding'

const runtime = {
  bots: {
    list: () => [
      { id: 'ivy', folderWorkspaceId: 'fw-ivy' },
      { id: 'rex', folderWorkspaceId: 'fw-rex' }
    ]
  }
}

const unusedBrowserFactory: RuntimeBrowserCommandsFactory = () => {
  throw new Error('browser commands are not invoked by setup page binding')
}

function setPage(browserPageId: string): Parameters<typeof requireSetupPageInAgentWorkspace>[2] {
  return { action: 'set', browserPageId }
}

function engineTab(browserPageId: string): RuntimeMobileSessionBrowserTab {
  return {
    type: 'browser',
    id: browserPageId,
    title: 'Google Cloud Console',
    browserWorkspaceId: browserPageId,
    browserPageId,
    url: 'https://console.cloud.google.com/',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    isActive: true
  }
}

function catchBindingError(botId: string, browserPageId: string): InvalidArgumentError {
  try {
    requireSetupPageInAgentWorkspace(runtime, botId, setPage(browserPageId))
  } catch (error) {
    if (error instanceof InvalidArgumentError) {
      return error
    }
    throw error
  }
  throw new Error(`Expected binding ${browserPageId} for ${botId} to fail`)
}

describe('requireSetupPageInAgentWorkspace on server-hosted engine tabs', () => {
  afterEach(() => {
    setRuntimeBrowserCommandsFactory(null)
    setOwnBrowserPageWorkspace(null)
  })

  it("explains why an engine tab in the agent's own folder cannot be bound", () => {
    setRuntimeBrowserCommandsFactory(unusedBrowserFactory, {
      listEngineSessionTabs: (worktreeId) =>
        worktreeId === 'folder:fw-ivy' ? [engineTab('ivy-engine-tab')] : []
    })

    const error = catchBindingError('ivy', 'ivy-engine-tab')
    expect(error.message).toContain(
      "Browser page ivy-engine-tab is running in this server's headless browser rather than a paired Orca desktop browser"
    )
    expect(error.message).toContain('capture the Google app key download')
    expect(error.message).toContain('orca open-url --url https://console.cloud.google.com/ --json')
    expect(error.message).toContain('guide-browser')
    expect(error.message).not.toContain("isn't one of this agent's tabs")
  })

  it("keeps the generic error for another agent's server-hosted engine tab", () => {
    setRuntimeBrowserCommandsFactory(unusedBrowserFactory, {
      listEngineSessionTabs: (worktreeId) =>
        worktreeId === 'folder:fw-rex' ? [engineTab('rex-engine-tab')] : []
    })

    // Confirm the tab is recognized for its owner while another agent never learns it exists.
    expect(() =>
      requireSetupPageInAgentWorkspace(runtime, 'rex', setPage('rex-engine-tab'))
    ).toThrow('paired Orca desktop browser')
    expect(() =>
      requireSetupPageInAgentWorkspace(runtime, 'ivy', setPage('rex-engine-tab'))
    ).toThrow("Browser page rex-engine-tab isn't one of this agent's tabs.")
  })
})
