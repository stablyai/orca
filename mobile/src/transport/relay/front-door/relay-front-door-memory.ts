import AsyncStorage from '@react-native-async-storage/async-storage'
import * as z from 'zod'
import { readNetworkFingerprint } from '../../connection/host-path-memory'
import { RELAY_FRONT_DOOR_HOSTS } from './relay-front-doors'

const STORAGE_KEY = 'orca:relay-front-door:v1'
// The address the computer was given leads again after this long, so a lifted block is noticed.
const PREFERENCE_TTL_MS = 24 * 60 * 60 * 1000
// One slow moment is not a blocked network, however many dials it slowed: wins count a minute apart.
const WINS_TO_PREFER = 2
const WIN_SPACING_MS = 60_000
const MAX_NETWORKS = 16
// While both front doors fail the edge itself may be down: a second dial at once
// on each refusal would double its load.
const BOTH_FAILED_HOLD_MS = 30_000
// A silent open is weak evidence (the edge may be slow), so it is neither saved nor kept long.
const SILENT_AVOID_MS = 10 * 60 * 1000
const NETWORK_READ_LIMIT_MS = 100

const PreferencesSchema = z.record(
  z.string(),
  z.object({
    host: z.string().refine((host) => RELAY_FRONT_DOOR_HOSTS.includes(host)),
    at: z.number()
  })
)
type Preferences = z.infer<typeof PreferencesSchema>

type Dependencies = {
  readNetwork: () => Promise<string | null>
  load: () => Promise<string | null>
  save: (value: string) => Promise<void>
  now: () => number
}

/** Which front door works from the network the phone is on; it orders dials, never adds a host. */
export class RelayFrontDoorMemory {
  private preferences: Preferences = {}
  private loaded = false
  private loading: Promise<void> | null = null
  private readonly wins = new Map<string, { host: string; count: number; at: number }>()
  private bothFailed: { at: number; network: string | null } | null = null
  private silent: { at: number; network: string | null; host: string } | null = null

  constructor(private readonly dependencies: Dependencies) {
    void this.load()
  }

  /** Synchronously null once loaded with nothing remembered, so an unaffected phone never waits. */
  preferredHost(network: Promise<string | null>): Promise<string | null> | null {
    if (this.loaded && this.remembersNothing()) {
      return null
    }
    const read = this.load().then(async () =>
      this.remembersNothing() ? null : this.preferredOn(await network)
    )
    return Promise.race([
      read,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), NETWORK_READ_LIMIT_MS))
    ])
  }

  private remembersNothing(): boolean {
    return !this.silent && Object.keys(this.preferences).length === 0
  }

  private preferredOn(network: string | null): string | null {
    const { silent } = this
    if (silent && this.dependencies.now() - silent.at >= SILENT_AVOID_MS) {
      this.silent = null
    } else if (silent?.network === network) {
      return RELAY_FRONT_DOOR_HOSTS.find((host) => host !== silent.host) ?? null
    }
    const entry = network ? this.preferences[network] : undefined
    return entry && !this.isExpired(entry) ? entry.host : null
  }

  async mayDialSecondAtOnce(dialedOn: Promise<string | null>): Promise<boolean> {
    const failed = this.bothFailed
    if (!failed || this.dependencies.now() - failed.at >= BOTH_FAILED_HOLD_MS) {
      return true
    }
    // A network read that hangs must not cost the phone its only other address.
    const network = await Promise.race([
      dialedOn,
      new Promise<undefined>((resolve) =>
        setTimeout(() => resolve(undefined), NETWORK_READ_LIMIT_MS)
      )
    ])
    return network !== failed.network
  }

  async noteBothFailed(dialedOn: Promise<string | null>): Promise<void> {
    const at = this.dependencies.now()
    this.bothFailed = { at, network: await dialedOn }
  }

  /** A front door opened but never sent a frame. */
  async noteSilent(host: string, dialedOn: Promise<string | null>): Promise<void> {
    const at = this.dependencies.now()
    this.silent = { at, network: await dialedOn, host }
  }

  /** `host` led because of what is remembered here, and did not open (or the edge turned it away). */
  async forgetLead(host: string, dialedOn: Promise<string | null>): Promise<void> {
    if (this.silent && this.silent.host !== host) {
      this.silent = null
    }
    const [network] = await Promise.all([dialedOn, this.load()])
    if (network && this.preferences[network]?.host === host) {
      await this.store(network, null)
    }
  }

  /** A front door answered; `beaten` is the one that led this dial and did not. */
  async noteAnswered(
    host: string,
    beaten: string | null,
    dialedOn: Promise<string | null>
  ): Promise<void> {
    this.bothFailed = null
    if (this.silent?.host === host) {
      this.silent = null
    }
    const [network] = await Promise.all([dialedOn, this.load()])
    if (!network) {
      return
    }
    const entry = this.preferences[network]
    const lead = this.wins.get(network)
    if (!beaten) {
      if (lead && lead.host !== host) {
        this.wins.delete(network)
      }
      // The computer's address led after expiry and answered: the block is gone.
      if (entry && entry.host !== host && this.isExpired(entry)) {
        await this.store(network, null)
      }
      return
    }
    if (entry && entry.host === beaten && !this.isExpired(entry)) {
      await this.store(network, null)
      return
    }
    const now = this.dependencies.now()
    const sameLead = lead?.host === host ? lead : null
    if (sameLead && now - sameLead.at < WIN_SPACING_MS && entry?.host !== host) {
      return
    }
    const count = (sameLead?.count ?? 0) + 1
    if (entry?.host === host || count >= WINS_TO_PREFER) {
      this.wins.delete(network)
      await this.store(network, host)
    } else {
      this.wins.set(network, { host, count, at: now })
    }
  }

  private async store(network: string, host: string | null): Promise<void> {
    const { [network]: _replaced, ...others } = this.preferences
    const kept = Object.entries(others)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, MAX_NETWORKS - 1)
    this.preferences = Object.fromEntries(
      host ? [[network, { host, at: this.dependencies.now() }], ...kept] : kept
    )
    await this.dependencies.save(JSON.stringify(this.preferences)).catch(() => {})
  }

  private isExpired(entry: { at: number }): boolean {
    const age = this.dependencies.now() - entry.at
    return age < 0 || age >= PREFERENCE_TTL_MS
  }

  readNetwork(): Promise<string | null> {
    return this.dependencies.readNetwork().catch(() => null)
  }

  private load(): Promise<void> {
    this.loading ??= Promise.resolve()
      .then(() => this.dependencies.load())
      .then((stored) => {
        const parsed = PreferencesSchema.safeParse(stored ? JSON.parse(stored) : {})
        this.preferences = Object.fromEntries(
          Object.entries(parsed.success ? parsed.data : {}).filter(
            ([, entry]) => !this.isExpired(entry)
          )
        )
      })
      .catch(() => {})
      .finally(() => {
        this.loaded = true
      })
    return this.loading
  }
}

export const relayFrontDoorMemory = new RelayFrontDoorMemory({
  readNetwork: readNetworkFingerprint,
  load: () => AsyncStorage.getItem(STORAGE_KEY),
  save: (value) => AsyncStorage.setItem(STORAGE_KEY, value),
  now: Date.now
})
