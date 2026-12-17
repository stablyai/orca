import type {
  BrowserProfileCreateResult,
  BrowserProfileDeleteResult,
  BrowserProfileListResult,
  BrowserProfileSetDefaultResult,
  BrowserTabProfileCloneResult,
  BrowserTabProfileShowResult,
  BrowserTabSetProfileResult
} from '../../shared/browser/runtime/runtime-browser-contracts'
import type { CommandHandler } from '../dispatch/dispatch'
import { getPresentStringFlag, getRequiredStringFlag } from '../arguments/flags'
import {
  formatBrowserProfileList,
  formatTabProfileClone,
  formatTabProfileShow
} from './browser-format'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { getBrowserCommandTarget } from './browser-command-target'

function parseScopeFlag(flags: Map<string, string | boolean>): 'isolated' | 'imported' {
  const raw = getPresentStringFlag(flags, 'scope')
  if (raw === undefined || raw === 'isolated') {
    return 'isolated'
  }
  if (raw === 'imported') {
    return 'imported'
  }
  throw new RuntimeClientError('invalid_argument', '--scope must be "isolated" or "imported"')
}

export const BROWSER_PROFILE_HANDLERS: Record<string, CommandHandler> = {
  'tab profile list': async ({ client, json }) => {
    const result = await client.call<BrowserProfileListResult>('browser.profileList')
    printResult(result, json, formatBrowserProfileList)
  },
  'tab profile create': async ({ flags, client, json }) => {
    const label = getRequiredStringFlag(flags, 'label')
    const scope = parseScopeFlag(flags)
    const result = await client.call<BrowserProfileCreateResult>('browser.profileCreate', {
      label,
      scope
    })
    if (result.result.profile === null) {
      // Client validation cannot guarantee the server accepted creation; null must not read as success.
      throw new RuntimeClientError(
        'runtime_error',
        `Failed to create browser profile (label=${label}, scope=${scope})`
      )
    }
    printResult(
      result,
      json,
      (value) =>
        `Created profile ${value.profile?.id ?? 'unknown'} (${value.profile?.label ?? label})`
    )
  },
  'tab profile delete': async ({ flags, client, json }) => {
    const profileId = getRequiredStringFlag(flags, 'profile')
    const result = await client.call<BrowserProfileDeleteResult>('browser.profileDelete', {
      profileId
    })
    printResult(result, json, (value) =>
      value.deleted
        ? `Deleted profile ${value.profileId}`
        : `Profile ${value.profileId} was not deleted`
    )
    if (!result.result.deleted) {
      process.exitCode = 1
    }
  },
  'tab profile set-default': async ({ flags, client, json }) => {
    const profileId = getRequiredStringFlag(flags, 'profile')
    const result = await client.call<BrowserProfileSetDefaultResult>('browser.profileSetDefault', {
      profileId
    })
    printResult(
      result,
      json,
      (value) => `Default browser profile set to ${value.profileLabel} (${value.profileId})`
    )
  },
  'tab profile set': async ({ flags, client, cwd, json }) => {
    const profileId = getRequiredStringFlag(flags, 'profile')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserTabSetProfileResult>('browser.tabSetProfile', {
      ...target,
      profileId
    })
    printResult(
      result,
      json,
      (value) =>
        `Switched ${value.browserPageId} to ${value.profileLabel ?? value.profileId ?? 'default'}`
    )
  },
  'tab profile show': async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserTabProfileShowResult>('browser.tabProfileShow', target)
    printResult(result, json, formatTabProfileShow)
  },
  'tab profile use-default': async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    let profileId = 'default'
    try {
      profileId =
        (await client.call<BrowserProfileListResult>('browser.profileList')).result
          .defaultProfileId ?? 'default'
    } catch (error) {
      // Engine-less orcad, external Chromium, teammates, and older hosts without profileList fall back to built-in 'default'.
      const fallback = [
        'browser_unavailable',
        'browser_profile_unavailable',
        'forbidden',
        'method_not_found'
      ]
      if (!(error instanceof RuntimeClientError && fallback.includes(error.code ?? ''))) {
        throw error
      }
    }
    const setTab = (id: string) =>
      client.call<BrowserTabSetProfileResult>('browser.tabSetProfile', { ...target, profileId: id })
    const result = await setTab(profileId).catch((error) => {
      // Desktop-hosted pages on orcad only support Default, even when the sidecar has another default.
      if (
        profileId !== 'default' &&
        error instanceof RuntimeClientError &&
        error.code === 'invalid_argument' &&
        error.message.includes('use the Default profile')
      ) {
        return setTab('default')
      }
      throw error
    })
    printResult(
      result,
      json,
      (v) => `Switched ${v.browserPageId} to ${v.profileLabel ?? v.profileId ?? 'Default'}`
    )
  },
  'tab profile clone': async ({ flags, client, cwd, json }) => {
    const profileId = getRequiredStringFlag(flags, 'profile')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserTabProfileCloneResult>('browser.tabProfileClone', {
      ...target,
      profileId
    })
    printResult(result, json, formatTabProfileClone)
  }
}
