import { posix, win32 } from 'node:path'
import { EngineError, type Actor } from '../contracts'
import { createEngine } from '../engine'
import { text, type Command } from './command'
import { connectFromEnvironment } from './engine-connection'
import { print } from './output'

export const DSN_ENV = 'QUIBO_ENGINE_DSN'

/** The only command that opens the database: nobody has a token before the first owner exists. */
async function createFirstOwner(dsn: string, name: string, computer: string): Promise<string> {
  const engine = createEngine({ dsn, host: '127.0.0.1', port: 0, runner: 'fake', options: {} })
  try {
    await engine.db.migrate()
    const system: Actor = { kind: 'engine', memberId: null, machineId: null, role: 'owner' }
    if ((await engine.members.list(system)).length) {
      throw new EngineError(
        'forbidden',
        'This database already has members: use the token in the engine settings file'
      )
    }
    const owner = await engine.members.add(system, name, 'owner')
    const actor: Actor = { ...system, memberId: owner.id }
    const machine = await engine.machines.register(actor, { name: computer, kind: 'computer' })
    return (await engine.machines.issueToken(actor, machine.id)).token
  } finally {
    await engine.db.close()
  }
}

export const setupCommands: Command[] = [
  {
    usage: 'init',
    options: { owner: { type: 'string' }, computer: { type: 'string' } },
    async run(_args, flags) {
      const dsn = process.env[DSN_ENV]
      const owner = text(flags, 'owner')
      const computer = text(flags, 'computer')
      if (!dsn || !owner || !computer) {
        throw new EngineError('invalid', `init needs ${DSN_ENV}, --owner and --computer`)
      }
      print(await createFirstOwner(dsn, owner, computer))
    }
  },
  {
    usage: 'project list',
    async run() {
      for (const project of await connectFromEnvironment().call('members', 'projects')) {
        print(project.name, project.repo ?? project.folder ?? '', project.id)
      }
    }
  },
  {
    usage: 'project add <name>',
    options: { repo: { type: 'string' }, folder: { type: 'string' } },
    async run([name], flags) {
      const folder = text(flags, 'folder')
      // Not resolved here: the folder is on the machine that runs the agents, not this one.
      if (folder !== undefined && !posix.isAbsolute(folder) && !win32.isAbsolute(folder)) {
        throw new EngineError('invalid', `--folder must be an absolute path, not ${folder}`)
      }
      const project = await connectFromEnvironment().call('members', 'addProject', {
        name,
        repo: text(flags, 'repo') ?? null,
        folder: folder ?? null
      })
      print(project.name, project.id)
    }
  }
]
