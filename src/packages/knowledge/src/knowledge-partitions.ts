import { lstat, mkdir, realpath } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import { join } from 'node:path'
import type SyncDatabase from '../../../main/sqlite/sync-database'
import { syncDirectory } from '../../../main/filesystem/durable-file-write'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import {
  knowledgeScopeSchema,
  type KnowledgeScope
} from '../../../shared/knowledge/knowledge-record'

export class KnowledgePartitions {
  constructor(
    private readonly root: string,
    private readonly db: SyncDatabase
  ) {}

  async ensure(value: KnowledgeScope, provision: boolean): Promise<boolean> {
    const scope = knowledgeScopeSchema.parse(value)
    const key = scope.visibility === 'private' ? 'private' : `conversations/${scope.sessionId}`
    const parent = scope.visibility === 'private' ? this.root : join(this.root, 'conversations')
    const parentInfo = await lstat(parent)
    if (
      !parentInfo.isDirectory() ||
      parentInfo.isSymbolicLink() ||
      (await realpath(parent)) !== parent
    ) {
      throw new Error('Knowledge partition parent is not a real directory')
    }
    const path = join(this.root, key)
    const existing = this.db.prepare('SELECT state,identity FROM partitions WHERE scope=?').get(key)
    if (existing && existing.state !== 'ready' && existing.state !== 'provisioning') {
      throw new Error('Knowledge partition state is invalid')
    }
    let info: BigIntStats | undefined
    try {
      info = await lstat(path, { bigint: true })
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
    }
    if (!info) {
      if (existing?.state === 'ready') {
        throw new Error('Knowledge partition disappeared; it will not be recreated empty')
      }
      if (!provision) {
        if (existing) {
          throw new Error('Knowledge partition provisioning is incomplete')
        }
        return false
      }
      this.db
        .prepare(
          "INSERT INTO partitions(scope,state,identity) VALUES (?,'provisioning',NULL) ON CONFLICT(scope) DO NOTHING"
        )
        .run(key)
      await mkdir(path, { mode: 0o700 })
      await syncDirectory(parent)
      info = await lstat(path, { bigint: true })
    }
    if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(path)) !== path) {
      throw new Error('Knowledge partition is not a real directory')
    }
    const stamp = `${info.dev}:${info.ino}`
    if (existing?.state === 'ready' && existing.identity !== stamp) {
      throw new Error('Knowledge partition identity changed; recovery review required')
    }
    this.db
      .prepare(
        "INSERT INTO partitions(scope,state,identity) VALUES (?,'ready',?) ON CONFLICT(scope) DO UPDATE SET state='ready',identity=excluded.identity WHERE partitions.state='provisioning'"
      )
      .run(key, stamp)
    return true
  }
}
