import { homedir } from 'node:os'
import { join } from 'node:path'
import type { CommandHandler } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  checkAdePort,
  installAdeService,
  readAdeServiceStatus,
  renderAdeSystemdUnit,
  stageAdeRuntime,
  uninstallAdeService
} from './ade-service'
import { buildAdeEnvironment, renderAdeShellEnvironment, resolveAdeProfile } from './ade-profile'

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function profileFromFlags(flags: ReadonlyMap<string, string | boolean>) {
  const portValue = optionalString(flags.get('port'))
  const port = portValue === undefined ? undefined : Number(portValue)
  if (portValue !== undefined && !Number.isInteger(port)) {
    throw new RuntimeClientError('invalid_argument', `Invalid ADE port: ${portValue}`)
  }
  return resolveAdeProfile({
    homeDir: process.env.PERSISTANT_ADE_HOME ?? homedir(),
    rootDir: optionalString(flags.get('root')) ?? process.env.PERSISTANT_ADE_ROOT,
    dataDir: optionalString(flags.get('data-root')) ?? process.env.PERSISTANT_ADE_DATA_ROOT,
    runtimeDir:
      optionalString(flags.get('runtime-root')) ?? process.env.PERSISTANT_ADE_RUNTIME_ROOT,
    providerHomeDir:
      optionalString(flags.get('provider-home')) ?? process.env.PERSISTANT_ADE_PROVIDER_HOME,
    port,
    bind: optionalString(flags.get('bind'))
  })
}

function emit(result: Record<string, unknown>, json: boolean): void {
  console.log(
    json
      ? JSON.stringify({ ok: true, result }, null, 2)
      : Object.entries(result)
          .map(([key, value]) => `${key}: ${String(value)}`)
          .join('\n')
  )
}

function renderFromFlags(flags: ReadonlyMap<string, string | boolean>) {
  const profile = profileFromFlags(flags)
  const command = optionalString(flags.get('command')) ?? 'orca'
  const entry = optionalString(flags.get('runtime-entry'))
  const systemdUnitDir =
    optionalString(flags.get('unit-dir')) ?? join(homedir(), '.config/systemd/user')
  return renderAdeSystemdUnit({
    ...profile,
    command,
    entry,
    systemdUnitDir,
    pairing: flags.get('pairing') === true,
    pairingAddress: optionalString(flags.get('pairing-address'))
  })
}

async function delegatePairing(
  key: 'pair' | 'pair devices' | 'pair revoke',
  ctx: Parameters<CommandHandler>[0]
): Promise<void> {
  const profile = profileFromFlags(ctx.flags)
  const environment = buildAdeEnvironment(profile)
  await withAdeEnvironment(environment, async () => {
    const { PAIR_HANDLERS } = await import('../server/pair.js')
    await PAIR_HANDLERS[key]({
      flags: ctx.flags,
      client: ctx.client,
      cwd: ctx.cwd,
      json: ctx.json,
      rawArgs: ctx.rawArgs
    })
  })
}

async function delegateAccount(
  key: 'account add' | 'account list' | 'account select' | 'account rm',
  ctx: Parameters<CommandHandler>[0]
): Promise<void> {
  const profile = profileFromFlags(ctx.flags)
  await withAdeEnvironment(buildAdeEnvironment(profile), async () => {
    const { ACCOUNT_HANDLERS } = await import('../accounts/account.js')
    await ACCOUNT_HANDLERS[key](ctx)
  })
}

async function withAdeEnvironment(
  environment: Record<string, string>,
  action: () => Promise<void>
): Promise<void> {
  const previous = new Map<string, string | undefined>()
  for (const [name, value] of Object.entries(environment)) {
    previous.set(name, process.env[name])
    process.env[name] = value
  }
  try {
    await action()
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) {
        delete process.env[name]
      } else {
        process.env[name] = value
      }
    }
  }
}

export const ADE_HANDLERS: Record<string, CommandHandler> = {
  'ade account add': (ctx) => delegateAccount('account add', ctx),
  'ade account list': (ctx) => delegateAccount('account list', ctx),
  'ade account select': (ctx) => delegateAccount('account select', ctx),
  'ade account rm': (ctx) => delegateAccount('account rm', ctx),
  'ade env': async ({ flags, json }) => {
    const shell = flags.get('shell')
    if (json && shell !== undefined) {
      throw new RuntimeClientError('invalid_argument', 'Use either --json or --shell, not both.')
    }
    if (shell !== undefined && shell !== true && shell !== 'posix') {
      throw new RuntimeClientError(
        'invalid_argument',
        'ADE shell output currently supports POSIX only.'
      )
    }
    const profile = profileFromFlags(flags)
    if (shell !== undefined) {
      console.log(renderAdeShellEnvironment(profile))
      return
    }
    emit({ profile, environment: buildAdeEnvironment(profile) }, json)
  },
  'ade runtime stage': async ({ flags, json }) => {
    const sourceEntry = optionalString(flags.get('source'))
    if (!sourceEntry) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Usage: orca ade runtime stage --source <orcad.js>'
      )
    }
    emit(
      await stageAdeRuntime({
        homeDir: homedir(),
        rootDir: optionalString(flags.get('root')),
        dataDir: optionalString(flags.get('data-root')),
        runtimeDir: optionalString(flags.get('runtime-root')),
        providerHomeDir: optionalString(flags.get('provider-home')),
        sourceEntry
      }),
      json
    )
  },
  'ade pair': async (ctx) => delegatePairing('pair', ctx),
  'ade pair devices': async (ctx) => delegatePairing('pair devices', ctx),
  'ade pair revoke': async (ctx) => delegatePairing('pair revoke', ctx),
  'ade profile': async ({ flags, json }) => {
    const profile = profileFromFlags(flags)
    emit({ ...profile, environment: buildAdeEnvironment(profile) }, json)
  },
  'ade doctor': async ({ flags, json }) => {
    const profile = profileFromFlags(flags)
    const endpoint = await checkAdePort(profile)
    emit({ profile, endpoint, officialProfileUnaffected: true }, json)
  },
  'ade service render': async ({ flags, json }) => {
    const rendered = renderFromFlags(flags)
    emit(
      {
        unitPath: rendered.unitPath,
        serviceName: rendered.profile.serviceName,
        content: rendered.content
      },
      json
    )
  },
  'ade service install': async ({ flags, json }) => {
    if (flags.has('dry-run')) {
      const rendered = renderFromFlags(flags)
      emit(
        {
          installed: false,
          unitPath: rendered.unitPath,
          serviceName: rendered.profile.serviceName,
          content: rendered.content
        },
        json
      )
      return
    }
    const rendered = renderFromFlags(flags)
    const result = await installAdeService({
      ...rendered.profile,
      command: optionalString(flags.get('command')) ?? 'orca',
      entry: optionalString(flags.get('runtime-entry')),
      pairing: flags.get('pairing') === true,
      pairingAddress: optionalString(flags.get('pairing-address')),
      systemdUnitDir:
        optionalString(flags.get('unit-dir')) ?? join(homedir(), '.config/systemd/user')
    })
    emit({ installed: true, ...result }, json)
  },
  'ade service status': async ({ flags, json }) => {
    const unitDir = optionalString(flags.get('unit-dir')) ?? join(homedir(), '.config/systemd/user')
    emit(await readAdeServiceStatus(unitDir), json)
  },
  'ade service uninstall': async ({ flags, json }) => {
    const unitDir = optionalString(flags.get('unit-dir')) ?? join(homedir(), '.config/systemd/user')
    emit(await uninstallAdeService(unitDir), json)
  }
}
