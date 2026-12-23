import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

/** Written by the Quibo app (`broker-settings.ts` there). */
const settings = z.object({
  version: z.literal(1),
  organisations: z.array(z.object({ machineId: z.string() }))
})

export async function isSwitchedOn(
  userDataPath: string,
  machineId: string | null
): Promise<boolean> {
  let raw: string
  try {
    raw = await readFile(join(userDataPath, 'quibo-credential-broker.json'), 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false
    }
    throw new Error('The switch for keeping secrets away from agents could not be read')
  }
  try {
    const { organisations } = settings.parse(JSON.parse(raw))
    return organisations.some((entry) => entry.machineId === machineId)
  } catch {
    // The parser's own message quotes the file.
    throw new Error('The switch for keeping secrets away from agents could not be read')
  }
}
