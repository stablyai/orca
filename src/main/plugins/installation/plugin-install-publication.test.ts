import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDefaultLocalOrcaProfile } from '../../../shared/orca-profiles/orca-profiles'
import { initializeActiveTeamProfile } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { hashPluginTree } from '../artifacts/plugin-content-hash'
import { readPluginCurrentPointer } from './plugin-current-pointer'
import { readPluginInstallProvenance } from './plugin-install-provenance'
import type * as PluginInstallProvenance from './plugin-install-provenance'
import { readPluginLockfile } from './plugin-install-lockfile-store'
import { installStagedPluginTree } from './plugin-install-staging'

const afterProvenanceWrite = vi.hoisted((): { run: (() => void) | null } => ({ run: null }))
vi.mock('./plugin-install-provenance', async (importOriginal) => {
  const original = await importOriginal<typeof PluginInstallProvenance>()
  return {
    ...original,
    writePluginInstallProvenance: async (
      ...args: Parameters<typeof original.writePluginInstallProvenance>
    ) => {
      await original.writePluginInstallProvenance(...args)
      afterProvenanceWrite.run?.()
    }
  }
})

const pluginKey = 'samples.demo'
const roots: string[] = []

afterEach(async () => {
  afterProvenanceWrite.run = null
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function writeVersion(stagingDir: string, version: string): Promise<void> {
  await writeFile(
    join(stagingDir, 'orca-plugin.json'),
    JSON.stringify({
      manifestVersion: 1,
      id: 'demo',
      publisher: 'samples',
      name: 'Demo',
      version,
      engines: { orca: '>=1.0.0' },
      pluginApi: 1,
      contributes: { panels: [], commands: [], events: [] },
      capabilities: []
    })
  )
}

/** Installs 1.0.0 approved, then stages 1.0.1 whose publication would drop that approval. */
async function setUpUpdate() {
  const root = await mkdtemp(join(tmpdir(), 'orca-plugin-publication-'))
  roots.push(root)
  const pluginsDir = join(root, 'plugins')
  const stagingDir = join(root, 'source')
  const pluginDir = join(pluginsDir, pluginKey)
  await mkdir(stagingDir)
  const install = (beforePublish?: () => Promise<void>) =>
    installStagedPluginTree({
      pluginsDir,
      stagingDir,
      hostVersion: '1.4.0',
      source: { kind: 'local-path', path: stagingDir },
      resolvedCommit: null,
      identity: { pluginKey },
      beforePublish
    })
  await writeVersion(stagingDir, '1.0.0')
  const first = await install()
  if (!first.ok) {
    throw new Error(first.error)
  }
  await writeVersion(stagingDir, '1.0.1')
  const next = await hashPluginTree(stagingDir)
  if (!next.ok) {
    throw new Error(next.error)
  }
  const consents: Record<string, string> = { [pluginKey]: first.consentFingerprint }
  const dropApproval = vi.fn(async () => {
    delete consents[pluginKey]
  })
  const lockedHash = async () =>
    (await readPluginLockfile(pluginsDir)).plugins[pluginKey]?.contentHash
  return {
    root,
    pluginDir,
    install,
    first,
    nextHash: next.hash,
    consents,
    dropApproval,
    lockedHash
  }
}

describe('publishPluginInstall approval ordering', () => {
  it('drops the approval after the provenance write and before the current pointer moves', async () => {
    const update = await setUpUpdate()
    const observed: { provenance: unknown; current: string | null }[] = []
    const result = await update.install(async () => {
      await update.dropApproval()
      observed.push({
        provenance: await readPluginInstallProvenance(update.pluginDir, update.nextHash),
        current: await readPluginCurrentPointer(update.pluginDir)
      })
    })

    expect(result).toMatchObject({ ok: true, contentHash: update.nextHash })
    expect(observed).toEqual([
      {
        provenance: expect.objectContaining({ contentHash: update.nextHash }),
        current: update.first.contentHash
      }
    ])
    expect(update.consents).toEqual({})
    expect(await readPluginCurrentPointer(update.pluginDir)).toBe(update.nextHash)
    expect(await update.lockedHash()).toBe(update.nextHash)
  })

  it('keeps the approval and the old version when the team blocks the plugin after the provenance write', async () => {
    const update = await setUpUpdate()
    const localProfile = createDefaultLocalOrcaProfile(1)
    const cloud = {
      userId: 'member',
      cloudProfileId: 'member-profile',
      email: 'member@example.test',
      linkedAt: 1
    }
    afterProvenanceWrite.run = () => {
      initializeActiveTeamProfile(update.root, { ...localProfile, cloud })({
        accessToken: 'access',
        refreshToken: 'refresh',
        expiresAt: 2,
        identity: cloud,
        capabilities: {
          refreshedAt: 1,
          flags: { team_settings: true },
          teamPolicy: { orgIds: ['acme'], blockedPlugins: [pluginKey] }
        }
      })
    }
    try {
      const result = await update.install(update.dropApproval)

      expect(result).toEqual({ ok: false, error: 'Blocked by your team.' })
      expect(await readPluginInstallProvenance(update.pluginDir, update.nextHash)).not.toBeNull()
      expect(update.dropApproval).not.toHaveBeenCalled()
      expect(update.consents).toEqual({ [pluginKey]: update.first.consentFingerprint })
      expect(await readPluginCurrentPointer(update.pluginDir)).toBe(update.first.contentHash)
      expect(await update.lockedHash()).toBe(update.first.contentHash)
    } finally {
      initializeActiveTeamProfile(update.root, localProfile)(undefined)
    }
  })

  it('advances neither the current pointer nor the lockfile when dropping the approval fails', async () => {
    const update = await setUpUpdate()
    const result = await update.install(async () => {
      throw new Error('consent store unavailable')
    })

    expect(result).toEqual({ ok: false, error: 'consent store unavailable' })
    expect(await readPluginCurrentPointer(update.pluginDir)).toBe(update.first.contentHash)
    expect(await update.lockedHash()).toBe(update.first.contentHash)
  })
})
