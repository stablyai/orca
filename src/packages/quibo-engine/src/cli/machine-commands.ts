import { EngineError, type Machine } from '../contracts'
import type { Command, Flags } from './command'
import { connectFromEnvironment, type EngineConnection } from './engine-connection'
import { findMachine } from './lookup'
import { print } from './output'

const line = (machine: Machine): void =>
  print(
    machine.name,
    machine.kind,
    `run-agents ${machine.runAgents ? 'on' : 'off'}`,
    machine.lastSeenAt ?? 'never seen',
    machine.blockedReason ?? '',
    machine.id
  )

/** Changing the token in use can leave nobody able to approve or manage machines. */
async function refuseSelf(engine: EngineConnection, machine: Machine, flags: Flags): Promise<void> {
  if (!flags.yes && (await engine.actor()).machineId === machine.id) {
    throw new EngineError(
      'invalid',
      `${machine.name} is this token's machine: it would lose its rights. Repeat with --yes`
    )
  }
}

const yes = { yes: { type: 'boolean' } } as const

export const machineCommands: Command[] = [
  {
    usage: 'machines',
    async run() {
      ;(await connectFromEnvironment().call('machines', 'list')).forEach(line)
    }
  },
  {
    usage: 'machine add <name>',
    options: { cloud: { type: 'boolean' } },
    async run([name], flags) {
      const kind = flags.cloud ? 'cloud' : 'computer'
      line(await connectFromEnvironment().call('machines', 'register', { name, kind }))
    }
  },
  {
    usage: 'token issue <machine>',
    options: yes,
    async run([ref], flags) {
      const engine = connectFromEnvironment()
      const machine = await findMachine(engine, ref)
      await refuseSelf(engine, machine, flags)
      // Printed alone so it can be redirected into a 0600 file; it cannot be read again.
      print((await engine.call('machines', 'issueToken', machine.id)).token)
    }
  },
  {
    usage: 'token revoke <machine>',
    options: yes,
    async run([ref], flags) {
      const engine = connectFromEnvironment()
      const machine = await findMachine(engine, ref)
      await refuseSelf(engine, machine, flags)
      await engine.call('machines', 'revokeToken', machine.id)
    }
  },
  {
    usage: 'run-agents <on|off> <machine>',
    options: yes,
    async run([state, ref], flags) {
      if (state !== 'on' && state !== 'off') {
        throw new EngineError('invalid', 'run-agents takes on or off')
      }
      const engine = connectFromEnvironment()
      const machine = await findMachine(engine, ref)
      if (state === 'on') {
        await refuseSelf(engine, machine, flags)
      }
      line(await engine.call('machines', 'setRunAgents', machine.id, state === 'on'))
    }
  },
  {
    usage: 'machine remove <machine>',
    async run([ref]) {
      const engine = connectFromEnvironment()
      const machine = await findMachine(engine, ref)
      await engine.call('machines', 'remove', machine.id)
      print(`Removed ${machine.name}. Its history stays.`)
    }
  }
]
