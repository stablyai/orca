import { describe, expect, it } from 'vitest'
import {
  nativeChatVisualsInheritedEnvToDelete,
  nativeChatVisualsWritableFolders,
  withNativeChatVisualsEnv
} from './native-chat-visuals-delivery'

describe('chat storage child environment', () => {
  const inherited = {
    ORCA_CHAT_SCRATCH_DIR: '/other-chat/reports',
    ORCA_CHAT_TEMP_DIR: '/other-chat/build',
    ORCA_CHAT_VISUALS_DIR: '/legacy',
    HOME: '/home/user'
  }
  const visuals = {
    folder: '/this-chat/reports',
    temporaryFolder: '/this-chat/build',
    skill: { pluginDir: '/plugin', skillsRoot: '/plugin/skills' }
  }
  it('passes both own paths and their writable roots while preserving unrelated environment', () => {
    expect(withNativeChatVisualsEnv(inherited, visuals)).toEqual({
      HOME: '/home/user',
      ORCA_CHAT_SCRATCH_DIR: visuals.folder,
      ORCA_CHAT_TEMP_DIR: visuals.temporaryFolder
    })
    expect(nativeChatVisualsWritableFolders(visuals)).toEqual([
      visuals.folder,
      visuals.temporaryFolder
    ])
  })
  it('strips both inherited paths on unsupported launches and supports older launch inputs', () => {
    expect(withNativeChatVisualsEnv(inherited, null)).toEqual({ HOME: '/home/user' })
    expect(
      withNativeChatVisualsEnv(inherited, { folder: visuals.folder, skill: visuals.skill })
    ).toEqual({ HOME: '/home/user', ORCA_CHAT_SCRATCH_DIR: visuals.folder })
  })
  it('uses the profile store, removes a prior profile injection and preserves user store overrides', () => {
    const launch = { ...visuals, dependencyStore: '/this-profile/pnpm' }
    const env = {
      ...inherited,
      ORCA_CHAT_PNPM_STORE_DIR: '/other-profile/pnpm',
      npm_config_store_dir: '/other-profile/pnpm'
    }
    expect(withNativeChatVisualsEnv(env, launch)).toMatchObject({
      ORCA_CHAT_PNPM_STORE_DIR: launch.dependencyStore,
      pnpm_config_store_dir: launch.dependencyStore,
      npm_config_store_dir: launch.dependencyStore
    })
    expect(withNativeChatVisualsEnv(env, null)).toEqual({ HOME: '/home/user' })
    expect(
      withNativeChatVisualsEnv({ ...env, npm_config_store_dir: '/user/store' }, launch)
        .npm_config_store_dir
    ).toBe('/user/store')
    expect(nativeChatVisualsWritableFolders(launch)).toEqual([
      visuals.folder,
      visuals.temporaryFolder,
      launch.dependencyStore
    ])
  })
  it('drops an inherited temporary path when only the scratch folder could be prepared', () => {
    expect(
      nativeChatVisualsInheritedEnvToDelete({ folder: visuals.folder, skill: visuals.skill })
    ).toEqual(['ORCA_CHAT_TEMP_DIR', 'ORCA_CHAT_VISUALS_DIR', 'ORCA_CHAT_PNPM_STORE_DIR'])
  })
})
