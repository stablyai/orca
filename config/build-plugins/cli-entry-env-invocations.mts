import { join } from 'node:path'
import type * as Service from '../../src/main/backend/node-service-environment'
import type * as Hooks from '../../src/main/agent-hooks/installation/managed-agent-hook-controls'
import type * as DaemonSocket from '../../src/main/daemon/endpoint/publication/daemon-socket-endpoint-path'
import type * as GitLab from '../../src/main/gitlab/projects/project-ref-parser'
import type * as ServeUpdate from '../../src/main/managed-server/orcad-serve-update-runtime'
import type * as Doctor from '../../src/main/environment-doctor/environment-doctor-host'
import type * as SkillHost from '../../src/main/skills/bundled-skill-install/bundled-skill-local-host'
import type * as PluginHash from '../../src/main/plugins/artifacts/plugin-content-hash'
import type * as ActiveProfile from '../../src/main/persistence/profile-state/offline-access/profile-state-active-location'
import type * as Storage from '../../src/main/persistence/profile-state/database/profile-state-storage-classification'
import type * as Settings from '../../src/main/persistence/profile-state/offline-access/profile-state-offline-settings'
import type { CLI_MAIN_ENTRY_NAMES } from './cli-main-entry-names.ts'

// Each callback must return the operation so the probe waits for async work before certifying exit.
export const CLI_INVOCATIONS = {
  'backend/node-service-environment': (entry: typeof Service, dir: string) =>
    entry.createNodeServiceEnvironment({
      getPath: () => dir,
      getAppPath: () => dir,
      getVersion: () => '0.0.0',
      isPackaged: () => false
    }),
  'agent-hooks/installation/managed-agent-hook-controls': (entry: typeof Hooks) =>
    entry.applyAgentStatusHooksEnabled(false, null, { agents: [] }),
  'daemon/endpoint/publication/daemon-socket-endpoint-path': (
    entry: typeof DaemonSocket,
    dir: string
  ) => entry.daemonSocketDirIsTrusted(join(dir, 'daemon.sock')),
  'gitlab/projects/project-ref-parser': (entry: typeof GitLab) =>
    entry.parseRemoteProjectRefCandidate('https://gitlab.com/example/project.git'),
  'managed-server/orcad-serve-update-runtime': (entry: typeof ServeUpdate) =>
    entry.resolveOrcadActivationReadinessTimeout(undefined, 1000),
  'environment-doctor/environment-doctor-host': (entry: typeof Doctor) =>
    entry.createHostEnvironmentDoctorDeps(),
  'skills/bundled-skill-install/bundled-skill-local-host': (entry: typeof SkillHost, dir: string) =>
    entry.localBundledSkillInput({
      userDataPath: dir,
      destination: { scope: 'global', homeDirectory: dir },
      agents: [],
      claudeConfigDirectory: dir,
      selection: {}
    }),
  'plugins/artifacts/plugin-content-hash': (entry: typeof PluginHash, dir: string) =>
    entry.hashPluginTree(dir),
  'persistence/profile-state/offline-access/profile-state-active-location': (
    entry: typeof ActiveProfile,
    dir: string
  ) => entry.getActiveProfileStateLocation(dir),
  'persistence/profile-state/database/profile-state-storage-classification': (
    entry: typeof Storage,
    dir: string
  ) => entry.classifyProfileStateStorage(join(dir, 'data.json'), join(dir, 'state.db')),
  'persistence/profile-state/offline-access/profile-state-offline-settings': (
    entry: typeof Settings,
    dir: string
  ) =>
    entry.resolveAgentHookSettingsPath({
      profileId: 'smoke',
      dataFile: join(dir, 'data.json'),
      databaseFile: join(dir, 'state.db')
    })
} satisfies Partial<Record<(typeof CLI_MAIN_ENTRY_NAMES)[number], unknown>>
