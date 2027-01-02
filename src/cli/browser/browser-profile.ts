import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { CommandHandler } from '../dispatch/dispatch'
import { getPresentStringFlag, getRequiredStringFlag } from '../arguments/flags'
import {
  formatBrowserProfileList,
  formatTabProfileClone,
  formatTabProfileShow
} from './browser-format'
import { printBrowserResult } from './browser-result-output'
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

const DEFAULT_LIST_FALLBACK = new Set(['browser_profile_unavailable', 'forbidden'])

export const BROWSER_PROFILE_HANDLERS: Record<string, CommandHandler> = {
  'tab profile list': async ({ client, json }) => {
    const result = await client.call('browser.profileList')
    printBrowserResult(result, json, formatBrowserProfileList)
  },
  'tab profile create': async ({ flags, client, json }) => {
    const label = getRequiredStringFlag(flags, 'label')
    const scope = parseScopeFlag(flags)
    const result = await client.call('browser.profileCreate', {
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
    printBrowserResult(
      result,
      json,
      (value) =>
        `Created profile ${value.profile?.id ?? 'unknown'} (${value.profile?.label ?? label})`
    )
  },
  'tab profile rename': async ({ flags, client, json }) => {
    const profileId = getRequiredStringFlag(flags, 'profile')
    const label = getRequiredStringFlag(flags, 'label')
    const result = await client.call('browser.profileRename', { profileId, label })
    const { profile } = result.result
    if (!profile) {
      throw new RuntimeClientError(
        'runtime_error',
        `Profile ${profileId} was not renamed. It does not exist or is the Default profile.`
      )
    }
    printBrowserResult(result, json, () => `Renamed profile ${profile.id} to ${profile.label}`)
  },
  'tab profile delete': async ({ flags, client, json }) => {
    const profileId = getRequiredStringFlag(flags, 'profile')
    const result = await client.call('browser.profileDelete', {
      profileId
    })
    printBrowserResult(result, json, (value) =>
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
    const r = await client.call('browser.profileSetDefault', {
      profileId
    })
    printBrowserResult(
      r,
      json,
      (v) => `Default browser profile set to ${v.profileLabel} (${v.profileId})`
    )
  },
  'tab profile set': async ({ flags, client, cwd, json }) => {
    const profileId = getRequiredStringFlag(flags, 'profile')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.tabSetProfile', {
      ...target,
      profileId
    })
    printBrowserResult(
      result,
      json,
      (value) =>
        `Switched ${value.browserPageId} to ${value.profileLabel ?? value.profileId ?? 'default'}`
    )
  },
  'tab profile show': async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<RpcResultByMethod['browser.tabProfileShow']>(
      'browser.tabProfileShow',
      target
    )
    printBrowserResult(result, json, formatTabProfileShow)
  },
  'tab profile use-default': async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    let profileId = 'default'
    try {
      const list = await client.call('browser.profileList')
      profileId = list.result.defaultProfileId ?? 'default'
    } catch (error) {
      if (!(error instanceof RuntimeClientError && DEFAULT_LIST_FALLBACK.has(error.code))) {
        throw error
      }
    }
    const setTab = (id: string) =>
      client.call('browser.tabSetProfile', { ...target, profileId: id })
    const result = await setTab(profileId).catch((e) => {
      if (
        profileId !== 'default' &&
        e instanceof RuntimeClientError &&
        e.code === 'invalid_argument' &&
        e.message.includes('use the Default profile')
      ) {
        return setTab('default')
      }
      throw e
    })
    printBrowserResult(
      result,
      json,
      (v) => `Switched ${v.browserPageId} to ${v.profileLabel ?? v.profileId ?? 'Default'}`
    )
  },
  'tab profile clone': async ({ flags, client, cwd, json }) => {
    const profileId = getRequiredStringFlag(flags, 'profile')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.tabProfileClone', {
      ...target,
      profileId
    })
    printBrowserResult(result, json, formatTabProfileClone)
  }
}
