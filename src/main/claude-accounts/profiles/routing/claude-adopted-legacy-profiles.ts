import { lstatIfPresent } from '../../../filesystem/merged-directory-link'
import { claudeProfileMarkerPath, type ClaudeProfileDescriptor } from '../claude-profile-paths'
import { adoptLegacyClaudeProfiles } from '../setup/claude-profile-legacy-adoption'

type AdoptionInput = Omit<Parameters<typeof adoptLegacyClaudeProfiles>[0], 'prepare'>

/** Saved accounts whose legacy folder was adopted in place. Adoption runs once per router; while
 *  it runs, terminals are not routed, since a selected account may still be moving. */
export class AdoptedLegacyClaudeProfiles {
  running = false
  private adoption?: Promise<void>
  private readonly profiles = new Map<string, ClaudeProfileDescriptor>()

  adoptOnce(
    ready: Promise<unknown>,
    read: () => AdoptionInput,
    prepare: (profile: ClaudeProfileDescriptor) => Promise<unknown>,
    publish: () => void
  ): Promise<void> {
    return (this.adoption ??= this.adopt(ready, read, prepare, publish))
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
    prepare: (profile: ClaudeProfileDescriptor) => Promise<unknown>,
    publish: () => void
  ): Promise<void> {
    this.running = true
    try {
      publish()
      await ready
      await adoptLegacyClaudeProfiles({
        ...read(),
        prepare: async (profile) => {
          const marker = await lstatIfPresent(claudeProfileMarkerPath(profile)).catch(() => null)
          this.profiles.set(profile.accountId, profile)
          const refresh = prepare(profile)
          if (!marker?.isFile()) {
            await refresh
          }
        }
      })
    } finally {
      this.running = false
    }
    publish()
  }
}
