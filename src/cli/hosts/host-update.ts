import { existsSync, readFileSync } from 'node:fs'
import type { CommandHandler } from '../dispatch/dispatch'
import { runLocal, type RootRun } from './host-root'

// Apt reads DEBIAN_FRONTEND from the environment; sudo clears it, so every call sets it again.
function apt(args: readonly string[]): RootRun {
  return runLocal(
    'sudo',
    ['-n', 'env', 'DEBIAN_FRONTEND=noninteractive', 'apt-get', ...args],
    900_000
  )
}

function upgradableCount(): number {
  return apt(['-s', '-q', 'upgrade'])
    .stdout.split('\n')
    .filter((line) => line.startsWith('Inst ')).length
}

// Null means no reboot is pending; an empty list means one is pending without a package list.
function rebootPackages(): string[] | null {
  if (!existsSync('/var/run/reboot-required')) {
    return null
  }
  try {
    return readFileSync('/var/run/reboot-required.pkgs', 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
  } catch {
    return []
  }
}

export const HOST_UPDATE_HANDLER: CommandHandler = async ({ flags, json }) => {
  const checkOnly = flags.get('check') === true

  const refreshed = apt(['-q', 'update'])
  if (refreshed.code !== 0) {
    report('apt-get update failed', refreshed, json)
    return
  }

  let pending = upgradableCount()
  let applied = 0
  if (!checkOnly && pending > 0) {
    const upgraded = apt([
      '-y',
      '-q',
      '-o',
      'Dpkg::Options::=--force-confdef',
      '-o',
      'Dpkg::Options::=--force-confold',
      'upgrade'
    ])
    if (upgraded.code !== 0) {
      report('apt-get upgrade failed', upgraded, json)
      return
    }
    applied = pending
    pending = upgradableCount()
  }

  const reboot = rebootPackages()
  const forPackages = reboot && reboot.length > 0 ? ` for: ${reboot.join(', ')}` : ''

  if (json) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          check_only: checkOnly,
          upgradable: pending,
          applied,
          reboot_required: reboot !== null,
          reboot_packages: reboot ?? []
        },
        null,
        2
      )
    )
    return
  }
  console.log(checkOnly ? `upgradable: ${pending}` : `upgraded: ${applied}`)
  if (!checkOnly && pending > 0) {
    console.log(`still upgradable after the run: ${pending}`)
  }
  if (reboot !== null) {
    console.log(`a reboot is required${forPackages}`)
  }
}

function report(what: string, run: RootRun, json: boolean): void {
  const message = run.stderr.trim() || run.stdout.trim() || what
  if (json) {
    console.log(
      JSON.stringify({ ok: false, code: run.code, error: `${what}: ${message}` }, null, 2)
    )
  } else {
    console.error(`${what}: ${message}`)
  }
  process.exitCode = run.code || 1
}
