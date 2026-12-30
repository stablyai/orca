import { lstat } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'

export type LegacyDestinationIdentity = { main: string; wal: string }

export function legacyDestinationFileIdentity(file: BigIntStats): string {
  if (!file.isFile() || file.nlink !== 1n || file.ino === 0n) {
    throw new Error('invalid journal destination identity')
  }
  return `${file.dev}:${file.ino}`
}

export async function legacyDestinationMain(filename: string): Promise<string> {
  return legacyDestinationFileIdentity(await lstat(filename, { bigint: true }))
}

export async function legacyDestinationIdentity(
  filename: string
): Promise<LegacyDestinationIdentity> {
  const [main, wal] = await Promise.all([
    legacyDestinationMain(filename),
    legacyDestinationMain(`${filename}-wal`)
  ])
  return { main, wal }
}

export async function legacyFilePresent(filename: string): Promise<boolean> {
  return (await legacyFileStat(filename)) !== undefined
}

async function legacyFileStat(filename: string): Promise<BigIntStats | undefined> {
  try {
    return await lstat(filename, { bigint: true })
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

/** A WAL, SHM or rollback journal is still beside the original's name. */
export async function legacyCompanionsPresent(filename: string): Promise<boolean> {
  for (const suffix of ['-wal', '-shm', '-journal'] as const) {
    if ((await legacyFileStat(filename + suffix))?.isFile()) {
      return true
    }
  }
  return false
}
