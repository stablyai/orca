import { afterEach, describe, expect, it } from 'vitest'
import { botCreateCaller } from './bots-caller-gates'
import {
  cliBotCreateOptedIn,
  resetServeCliBotCreateAllowed,
  setServeCliBotCreateAllowed
} from '../../../bots/bot-cli-create'
import type { RpcContext } from '../core'

/** A create call as `orca bot create` builds it; the gate only reads which keys are set. */
const directCreate = {
  name: 'Triage',
  agent: 'codex',
  seed: { purpose: 'Triage incoming bugs.' }
}

function callerOf(
  caller: RpcContext['caller'],
  params: Record<string, unknown>,
  optedIn: boolean
): { refused: string | null } {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads caller and nothing else on the runtime.
  const context: RpcContext = { runtime: {} as RpcContext['runtime'], caller }
  try {
    botCreateCaller(context, params, optedIn)
    return { refused: null }
  } catch (error) {
    return { refused: error instanceof Error ? error.message : String(error) }
  }
}

const PROPOSE_ONE =
  'A bot can’t create a bot. Propose one with `orca bot create --offer`; your owner creates it from the card.'

afterEach(() => {
  resetServeCliBotCreateAllowed()
})

describe('bots.create caller gate', () => {
  it('refuses this machine’s CLI by default, with the propose-one message', () => {
    expect(callerOf({ kind: 'local-cli' }, directCreate, false)).toEqual({ refused: PROPOSE_ONE })
  })

  it('lets this machine’s CLI create one once the owner opted in', () => {
    expect(callerOf({ kind: 'local-cli' }, directCreate, true)).toEqual({ refused: null })
  })

  it('refuses a paired CLI even when the owner opted in', () => {
    expect(
      callerOf({ kind: 'paired-device', deviceId: 'phone-1', agent: true }, directCreate, true)
    ).toEqual({ refused: PROPOSE_ONE })
  })

  it('leaves the owner’s window and phone as they are: they create outright, opted in or not', () => {
    expect(callerOf({ kind: 'desktop' }, directCreate, false)).toEqual({ refused: null })
    expect(callerOf({ kind: 'paired-device', deviceId: 'phone-1' }, directCreate, false)).toEqual({
      refused: null
    })
  })

  it('refuses an accepted card or share link, a hand-over, a launch and a permission mode from a CLI', () => {
    for (const key of [
      'fromOffer',
      'fromShare',
      'takingOver',
      'permissionMode',
      'launch',
      'importFrom'
    ]) {
      const { refused } = callerOf(
        { kind: 'local-cli' },
        { ...directCreate, [key]: { id: 'x' } },
        true
      )
      expect(refused, key).toContain(`\`${key}\``)
    }
  })

  it('ignores keys that are present but undefined', () => {
    expect(
      callerOf({ kind: 'local-cli' }, { ...directCreate, fromOffer: undefined }, true)
    ).toEqual({ refused: null })
  })
})

describe('cli bot create opt-in', () => {
  it('is off unless the settings say so or this serve process was started with the flag', () => {
    expect(cliBotCreateOptedIn(undefined)).toBe(false)
    expect(cliBotCreateOptedIn({})).toBe(false)
    expect(cliBotCreateOptedIn({ allowCliBotCreate: false })).toBe(false)
    expect(cliBotCreateOptedIn({ allowCliBotCreate: true })).toBe(true)
    setServeCliBotCreateAllowed(true)
    expect(cliBotCreateOptedIn({})).toBe(true)
  })
})
