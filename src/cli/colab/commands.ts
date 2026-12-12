import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import type { CommandHandler } from '../dispatch/dispatch'
import { getDefaultUserDataPath } from '../runtime/profile/metadata'
import { finishRun, startRun } from './run'
import { workspacePath } from '../../shared/colab/workspace-files'
import {
  getAccount,
  listAccounts,
  accountUsage,
  saveAccount,
  forgetAccount,
  type ColabAccount
} from '../../shared/colab/accounts'
import { listRuns, readResult, runDetail } from '../../shared/colab/history'

function runDirectory(flags: Map<string, string | boolean>, allowJson = false) {
  rejectRemoteSelectionFlags(flags, 'Colab runs. Use the terminal on the host with the workspace.')
  if (!allowJson && flags.has('json')) {
    throw new Error('Colab commands stream terminal output and do not support --json.')
  }
  return path.join(getDefaultUserDataPath(), 'colab-runs')
}

const run: CommandHandler = async ({ cwd, flags }) => {
  const directory = runDirectory(flags)
  if (!process.stdin.isTTY) {
    throw new Error(
      'Run this command in a workspace terminal to select files and confirm the Google account.'
    )
  }
  const root = await realpath(cwd)
  const selection = getOptionalStringFlag(flags, 'selection')
  const chosen = selection
    ? Buffer.from(selection, 'base64url').toString('utf8')
    : getOptionalStringFlag(flags, 'file')
  const selectedPath = chosen ? workspacePath(chosen) : undefined
  const prompts = createInterface({ input: process.stdin, output: process.stdout })
  const ask = (label: string) => prompts.question(`${label} `)
  const choice = async (label: string) => (await ask(label)).trim()
  async function paths(label: string) {
    const values: string[] = []
    console.log(`${label} Enter one relative path per line, then press Enter on an empty line.`)
    for (;;) {
      const value = await ask('>')
      if (!value) {
        return values
      }
      values.push(workspacePath(value))
    }
  }
  try {
    const gcloud =
      process.env.CLOUDSDK_CONFIG ||
      (process.platform === 'win32'
        ? path.join(process.env.APPDATA || homedir(), 'gcloud')
        : path.join(homedir(), '.config', 'gcloud'))
    const defaultADC =
      process.env.GOOGLE_APPLICATION_CREDENTIALS ||
      path.join(gcloud, 'application_default_credentials.json')
    const accounts = await listAccounts(directory)
    let selected: ColabAccount | undefined
    const selectedId = getOptionalStringFlag(flags, 'account')
    if (selectedId) {
      selected = await getAccount(directory, selectedId)
    } else if (accounts.length) {
      accounts.forEach((account, index) =>
        console.log(`${index + 1}. ${account.label} (${account.email})`)
      )
      const accountNumber = await choice('Saved account number (Enter to use another ADC file):')
      if (accountNumber) {
        selected = accounts[Number(accountNumber) - 1]
        if (!selected) {
          throw new Error('Unknown saved account.')
        }
      }
    }
    const credentials = selected
      ? (await getAccount(directory, selected.id)).credentials
      : await realpath((await ask(`Google user ADC file [${defaultADC}]:`)) || defaultADC)
    const entry = selectedPath ?? workspacePath(await ask('Training script or notebook:'))
    const evaluate = await ask('Evaluation script or notebook (optional):')
    const scripts = [entry, ...(evaluate ? [workspacePath(evaluate)] : [])]
    if (scripts.some((s) => !/\.(py|ipynb)$/.test(s))) {
      throw new Error('Select a .py or .ipynb file.')
    }
    const gpu = await choice('Accelerator [CPU] or GPU model (e.g. T4):')
    const uploads = await paths('Files to upload.')
    const requirements = await ask('Python requirements file (optional):')
    const outputs = await paths('Files to download from /content.')
    await startRun(
      directory,
      credentials,
      {
        root,
        scripts,
        uploads,
        requirements,
        outputs,
        gpu: gpu.toUpperCase() === 'CPU' ? '' : gpu.toUpperCase()
      },
      async (email) => {
        if (selected && selected.email.toLowerCase() !== email.toLowerCase()) {
          throw new Error('The credential file no longer matches the selected account.')
        }
        console.log(`Run ${scripts.join(' then ')} as ${email} on ${gpu || 'CPU'}.`)
        return (await choice('Start this Colab runtime? [y/N]')).toLowerCase() === 'y'
      }
    )
  } finally {
    prompts.close()
  }
}

export const COLAB_HANDLERS: Record<string, CommandHandler> = {
  'colab run': run,
  'colab accounts': async ({ flags }) =>
    console.log(JSON.stringify(await listAccounts(runDirectory(flags, true)), null, 2)),
  'colab account-add': async ({ flags }) =>
    console.log(
      JSON.stringify(
        await saveAccount(
          runDirectory(flags, true),
          getRequiredStringFlag(flags, 'label'),
          getRequiredStringFlag(flags, 'credentials')
        ),
        null,
        2
      )
    ),
  'colab account-forget': async ({ flags }) => {
    await forgetAccount(runDirectory(flags, true), getRequiredStringFlag(flags, 'id'))
    console.log('{}')
  },
  'colab usage': async ({ flags }) =>
    console.log(
      JSON.stringify(
        await accountUsage(runDirectory(flags, true), getRequiredStringFlag(flags, 'id')),
        null,
        2
      )
    ),
  'colab runs': async ({ flags, cwd }) =>
    console.log(
      JSON.stringify(await listRuns(runDirectory(flags, true), await realpath(cwd)), null, 2)
    ),
  'colab status': async ({ flags, cwd }) =>
    console.log(
      JSON.stringify(
        await runDetail(
          runDirectory(flags, true),
          getRequiredStringFlag(flags, 'id'),
          await realpath(cwd)
        ),
        null,
        2
      )
    ),
  'colab results': async ({ flags, cwd }) => {
    const base = runDirectory(flags, true)
    const id = getRequiredStringFlag(flags, 'id')
    const file = getOptionalStringFlag(flags, 'file')
    const root = await realpath(cwd)
    if (file) {
      console.log(JSON.stringify(await readResult(base, id, file, root), null, 2))
    } else {
      const { phase, outputs, artifacts } = await runDetail(base, id, root)
      console.log(JSON.stringify({ id, phase, outputs, artifacts }, null, 2))
    }
  },
  'colab recover': async ({ flags }) =>
    finishRun(runDirectory(flags), getRequiredStringFlag(flags, 'id'), true),
  'colab stop': async ({ flags }) =>
    finishRun(runDirectory(flags), getRequiredStringFlag(flags, 'id'), false)
}
