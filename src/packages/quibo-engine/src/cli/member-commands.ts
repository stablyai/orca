import { EngineError, ROLES, type Role } from '../contracts'
import type { Command } from './command'
import { connectFromEnvironment } from './engine-connection'
import { findMember } from './lookup'
import { print } from './output'

function parseRole(value: string): Role {
  const role = ROLES.find((known) => known === value)
  if (!role) {
    throw new EngineError('invalid', `Role must be one of ${ROLES.join(', ')}`)
  }
  return role
}

export const memberCommands: Command[] = [
  {
    usage: 'members',
    async run() {
      for (const member of await connectFromEnvironment().call('members', 'list')) {
        print(member.id, member.role, member.name)
      }
    }
  },
  {
    usage: 'member add <name> <role>',
    async run([name, role]) {
      const member = await connectFromEnvironment().call('members', 'add', name, parseRole(role))
      print(member.id, member.role, member.name)
    }
  },
  {
    usage: 'member role <member> <role>',
    async run([ref, role]) {
      const engine = connectFromEnvironment()
      const { id } = await findMember(engine, ref)
      const member = await engine.call('members', 'setRole', id, parseRole(role))
      print(member.id, member.role, member.name)
    }
  },
  {
    usage: 'member remove <member>',
    async run([ref]) {
      const engine = connectFromEnvironment()
      const member = await findMember(engine, ref)
      await engine.call('members', 'remove', member.id)
      print(`Removed ${member.name}`)
    }
  },
  {
    usage: 'member login <member>',
    options: { reset: { type: 'boolean' } },
    async run([ref], { reset }) {
      const engine = connectFromEnvironment()
      const { id } = await findMember(engine, ref)
      const { login, password } = await engine.call('members', 'createLogin', id, {
        reset: reset === true
      })
      console.log('Shown once; store it now.')
      print('login', login)
      print('password', password)
    }
  },
  {
    usage: 'member invite <member>',
    options: { reset: { type: 'boolean' }, hours: { type: 'string' } },
    async run([ref], { reset, hours }) {
      const engine = connectFromEnvironment()
      const { id } = await findMember(engine, ref)
      const { login, password } = await engine.call('members', 'createLogin', id, {
        reset: reset === true,
        inviteHours: typeof hours === 'string' ? Number(hours) : 72
      })
      console.log('Shown once; send it privately. It works once, until it expires.')
      print('login', login)
      print('code', password)
      console.log(
        'Teammate: set QUIBO_ENGINE_CENTRAL_DSN=postgres://<login>:<code>@<host>:<port>/<database>'
      )
      console.log('and start the engine service, which redeems the code on first start.')
    }
  }
]
