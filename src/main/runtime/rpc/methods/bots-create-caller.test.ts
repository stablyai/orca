import { afterEach, describe, expect, it, vi } from 'vitest'
import { botCreateCaller } from './bots/access/caller-gates'
import { resolveLocalCliHandOffWorkspaces } from './bots/roster/bots-create'
import {
  isCliBotCreateAllowed,
  setCliBotCreateAllowed,
  takeOrcadServeAllowCliBotCreate
} from '../../../bots/bot-cli-create'
import { sanitizeRendererSettingsUpdate } from '../../../ipc/settings/renderer-settings-update'
import { SettingsUpdate } from '../../../../shared/rpc-contract/client-ui/client-settings-params'
import {
  orcadServeArgs,
  serveOptionArgs
} from '../../../../shared/remote-runtime/serve-supervisor/orcad-serve-argv'
import { ORCA_SERVE_ALLOW_CLI_BOT_CREATE_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import { getServeOptions } from '../../../startup/serve-launch/serve-options'
import { parseArgs } from '../../../orcad/serve-startup/orcad-command-arguments'
import { InvalidArgumentError } from '../core'

const localCli = { caller: { kind: 'local-cli' } as const }
const pairedCli = {
  caller: { kind: 'paired-device', deviceId: 'd1', agent: true } as const
}
const phone = { caller: { kind: 'paired-device', deviceId: 'd1' } as const }
const desktop = { caller: { kind: 'desktop' } as const }
const offer = { fromOffer: { botId: 'b', offerId: 'o' } }
const share = {
  fromShare: { reviewId: '00000000-0000-4000-8000-000000000000', toolIds: [] }
}
const plainAndTemplate = {
  name: 'Triage',
  agent: 'codex',
  seed: { purpose: 'Triage bugs.', templateId: 'pr-review' },
  fromTemplate: { id: 'pr-review', skills: ['pr-review-checklist'] },
  handOff: [{ id: 'w1', name: 'orca' }]
}

describe('bots.create caller gate', () => {
  afterEach(() => setCliBotCreateAllowed(false))

  it('refuses the local CLI while neither serve flag nor desktop setting enables it', () => {
    expect(isCliBotCreateAllowed()).toBe(false)
    expect(isCliBotCreateAllowed({ allowCliBotCreate: false })).toBe(false)
    expect(() => botCreateCaller(localCli, {})).toThrow(/bot create --offer/)
    expect(() => botCreateCaller(localCli, {}, false)).toThrow(/bot create --offer/)
  })

  it('lets the local CLI create a plain or template bot when the serve flag or desktop setting is on', () => {
    setCliBotCreateAllowed(true)
    expect(isCliBotCreateAllowed({ allowCliBotCreate: false })).toBe(true)
    expect(() => botCreateCaller(localCli, plainAndTemplate)).not.toThrow()

    setCliBotCreateAllowed(false)
    const desktopAllowed = isCliBotCreateAllowed({ allowCliBotCreate: true })
    expect(desktopAllowed).toBe(true)
    expect(() => botCreateCaller(localCli, plainAndTemplate, desktopAllowed)).not.toThrow()
  })

  it('never lets a CLI accept a card, share link, or owner-only override even when allowed', () => {
    expect(() => botCreateCaller(localCli, offer, true)).toThrow(/bot create --offer/)
    expect(() => botCreateCaller(localCli, share, true)).toThrow(/bot create --offer/)
    expect(() =>
      botCreateCaller(localCli, { name: 'Triage', permissionMode: 'bypassPermissions' }, true)
    ).toThrow(/bot create --offer/)
    expect(() =>
      botCreateCaller(localCli, { name: 'Triage', launch: { model: 'gpt-5' } }, true)
    ).toThrow(/bot create --offer/)
    expect(() => botCreateCaller(localCli, { name: 'Triage', takingOver: true }, true)).toThrow(
      /bot create --offer/
    )
    expect(() =>
      botCreateCaller(
        localCli,
        { name: 'Triage', importFrom: { app: 'openclaw', name: 'A' } },
        true
      )
    ).toThrow(/bot create --offer/)
  })

  it('never lets a paired CLI create, even when allowed', () => {
    expect(() => botCreateCaller(pairedCli, plainAndTemplate, true)).toThrow(/bot create --offer/)
  })

  it("leaves the owner's window and phone as they were", () => {
    for (const context of [desktop, phone]) {
      expect(() => botCreateCaller(context, {}, false)).not.toThrow()
      expect(() => botCreateCaller(context, offer, false)).not.toThrow()
      expect(() =>
        botCreateCaller(context, { name: 'Triage', permissionMode: 'bypassPermissions' }, false)
      ).not.toThrow()
    }
  })

  it('prevents RPC settings.update from enabling allowCliBotCreate and sanitizes desktop IPC values', () => {
    expect(SettingsUpdate.safeParse({ allowCliBotCreate: true }).success).toBe(false)
    expect(sanitizeRendererSettingsUpdate({ allowCliBotCreate: true })).toEqual({
      allowCliBotCreate: true
    })
    expect(
      sanitizeRendererSettingsUpdate({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test runtime rejection of non-boolean IPC payload.
        allowCliBotCreate: 'yes' as unknown as boolean
      })
    ).toEqual({})
  })
})

describe('--allow-cli-bot-create reaches both serve runtimes', () => {
  afterEach(() => setCliBotCreateAllowed(false))

  it('is off unless passed', () => {
    expect(serveOptionArgs({}, '--serve-')).not.toContain('--serve-allow-cli-bot-create')
    expect(getServeOptions(['--serve']).allowCliBotCreate).toBe(false)
    expect(parseArgs([]).allowCliBotCreate).toBeUndefined()
  })

  it('survives the CLI to Electron, supervisor env, and direct orcad argv boundaries', () => {
    const electron = serveOptionArgs({ allowCliBotCreate: true }, '--serve-')
    expect(getServeOptions(['--serve', ...electron]).allowCliBotCreate).toBe(true)
    expect(() => botCreateCaller(localCli, {})).not.toThrow()
    expect(parseArgs(serveOptionArgs({ allowCliBotCreate: true }, '--')).allowCliBotCreate).toBe(
      true
    )

    // Supervisor must omit --allow-cli-bot-create from orcad argv and read env once and drop it.
    expect(orcadServeArgs({ allowCliBotCreate: true })).not.toContain('--allow-cli-bot-create')

    const env: NodeJS.ProcessEnv = { [ORCA_SERVE_ALLOW_CLI_BOT_CREATE_ENV]: '1' }
    expect(takeOrcadServeAllowCliBotCreate(env)).toBe(true)
    expect(env[ORCA_SERVE_ALLOW_CLI_BOT_CREATE_ENV]).toBeUndefined()
    expect(takeOrcadServeAllowCliBotCreate(env)).toBe(false)
    expect(takeOrcadServeAllowCliBotCreate({ [ORCA_SERVE_ALLOW_CLI_BOT_CREATE_ENV]: '0' })).toBe(
      false
    )
  })
})

describe('resolveLocalCliHandOffWorkspaces', () => {
  it('resolves local workspaces, substitutes host displayName, and deduplicates', async () => {
    const showManagedWorktree = vi.fn(async (selector: string) => ({
      id: selector === 'id:w1-alias' ? 'w1' : selector.slice(3),
      displayName: selector === 'id:w2' ? '' : 'Real App'
    }))
    const result = await resolveLocalCliHandOffWorkspaces({ showManagedWorktree } as never, [
      { id: 'w1', name: 'spoofed-name' },
      { id: 'w1-alias', name: 'another-name' },
      { id: 'w2', name: 'caller-w2' }
    ])
    expect(showManagedWorktree).toHaveBeenCalledWith('id:w1', 'local')
    expect(showManagedWorktree).toHaveBeenCalledWith('id:w1-alias', 'local')
    expect(showManagedWorktree).toHaveBeenCalledWith('id:w2', 'local')
    expect(result).toEqual([
      { id: 'w1', name: 'Real App' },
      { id: 'w2', name: 'w2' }
    ])
  })

  it('rejects unknown or non-local handOff workspaces with InvalidArgumentError', async () => {
    const showManagedWorktree = vi.fn(async () => {
      throw new Error('not found on local host')
    })
    await expect(
      resolveLocalCliHandOffWorkspaces({ showManagedWorktree } as never, [
        { id: 'wt-remote', name: 'remote' }
      ])
    ).rejects.toThrow(InvalidArgumentError)
  })
})
