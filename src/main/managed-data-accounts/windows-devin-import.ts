import { join } from 'node:path'
import { getWindowsRoamingAppDataPath } from '../startup/windows-startup/windows-app-data-path'
import { getManagedDataAccountService } from './service'

export async function importWindowsDevinAccount(label: string) {
  if (process.platform !== 'win32') {
    throw new Error('This Devin login import requires a Windows Orca host.')
  }
  const roaming = await getWindowsRoamingAppDataPath()
  const credential = join(roaming, 'devin', 'credentials.toml')
  try {
    return await getManagedDataAccountService().add('devin', roaming, label)
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'ENOENT' &&
      'path' in error &&
      error.path === credential
    ) {
      throw new Error(
        'Run `devin auth login` on this Windows host, then run `orca account add --agent devin` again.'
      )
    }
    throw error
  }
}
