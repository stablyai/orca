import {
  buildJsonlFileCheckpoint,
  openJsonlFileReader,
  resolveJsonlFileCheckpoint,
  validateJsonlFileReader,
  type JsonlFileCheckpoint,
  type JsonlFileReader
} from '../usage/source-input/jsonl/jsonl-file-checkpoint'
import type { QwenUsagePersistedFile } from './types'

export type QwenUsageParseCheckpoint = JsonlFileCheckpoint

export async function buildQwenUsageParseCheckpoint(
  filePath: string,
  parsedBytes: number,
  verifiedHeadDigest: string | null,
  reader?: JsonlFileReader
): Promise<QwenUsageParseCheckpoint | null> {
  return buildJsonlFileCheckpoint(filePath, parsedBytes, verifiedHeadDigest, reader)
}

export async function resolveQwenUsageParseCheckpoint(
  filePath: string,
  previous: QwenUsagePersistedFile | undefined,
  reader?: JsonlFileReader
): Promise<QwenUsageParseCheckpoint | null> {
  const resume = previous?.parseCheckpoint
  if (!resume) {
    return null
  }
  return (await resolveJsonlFileCheckpoint(filePath, resume, reader)) === null ? null : resume
}

export async function openQwenUsageJsonlReader(filePath: string): Promise<JsonlFileReader> {
  return openJsonlFileReader(filePath)
}

export async function validateQwenUsageJsonlReader(
  reader: JsonlFileReader,
  resume: QwenUsageParseCheckpoint | null | undefined
): Promise<boolean> {
  return validateJsonlFileReader(reader, resume ?? undefined)
}
