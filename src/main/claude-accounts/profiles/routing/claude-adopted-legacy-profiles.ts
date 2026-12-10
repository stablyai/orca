import { realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { lstatIfPresent } from '../../../filesystem/merged-directory-link'
import {
  claudeProfileMarkerPath,
  resolveClaudeDefaultHome,
  type ClaudeProfileDescriptor
} from '../claude-profile-paths'
import { adoptLegacyClaudeProfiles } from '../setup/claude-profile-legacy-adoption'

type AdoptionInput = Omit<Parameters<typeof adoptLegacyClaudeProfiles>[0], 'prepare'>

async function hasPreparedHistory(
  profile: ClaudeProfileDescriptor,
  defaultHome: string
): Promise<boolean> {
  try {
    const marker = await lstatIfPresent(claudeProfileMarkerPath(profile))
    if (!marker?.isFile()) {
      return false
    }
    const shared = await realpath(join(defaultHome, 'projects'))
    return (
      (await realpath(join(profile.home, 'projects'))) === shared &&
      (await stat(shared)).isDirectory()
    )
  } catch {
    return false
  }
}

/** Saved accounts whose legacy folder was adopted in place. Adoption runs once per router; while
 *  it runs, terminals are not routed, since a selected account may still be moving. */
export class AdoptedLegacyClaudeProfiles {
  running = false
  private adoption?: Promise<void>
  private published = false
  private readonly profiles = new Map<string, ClaudeProfileDescriptor>()

  async adoptOnce(
    ready: Promise<unknown>,
    read: () => AdoptionInput,
    prepare: (profile: ClaudeProfileDescriptor) => Promise<unknown>,
    publish: () => void
  ): Promise<void> {
    if (!this.adoption) {
      this.running = true
      try {
        publish()
      } catch (error) {
        this.running = false
        throw error
      }
      this.adoption = this.adopt(ready, read, prepare)
    }
    await this.adoption
    if (!this.published) {
      publish()
      this.published = true
    }
  }

  get(accountId: string): ClaudeProfileDescriptor | undefined {
    return this.profiles.get(accountId)
  }

  forget(accountId: string): void {
    this.profiles.delete(accountId)
  }

  homes(): string[] {
    return Array.from(this.profiles.values(), (profile) => profile.home)
  }

  private async adopt(
    ready: Promise<unknown>,
    read: () => AdoptionInput,
    prepare: (profile: ClaudeProfileDescriptor) => Promise<unknown>
  ): Promise<void> {
    try {
      await ready
      const input = read()
      const defaultHome = resolveClaudeDefaultHome(input.userHome, input.userConfigDir)
      await adoptLegacyClaudeProfiles({
        ...input,
        prepare: async (profile) => {
          const prepared = await hasPreparedHistory(profile, defaultHome)
          this.profiles.set(profile.accountId, profile)
          const refresh = prepare(profile)
          if (!prepared) {
            await refresh
          }
        }
      })
    } finally {
      this.running = false
    }
  }
}
