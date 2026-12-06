import type { FeishuConnection } from './feishu-connection'

export function wakeFeishuConnections(
  connections: Iterable<FeishuConnection>,
  stopping: boolean
): void {
  if (!stopping) {
    for (const connection of connections) {
      connection.wake()
    }
  }
}

export function watchFeishuConnections(
  connections: Iterable<FeishuConnection>,
  stopping: boolean
): void {
  if (!stopping) {
    for (const connection of connections) {
      connection.watch()
    }
  }
}

export async function stageFeishuFile(
  connection: FeishuConnection | undefined,
  stopping: boolean,
  externalId: string,
  mid: string,
  name: string,
  bytes: Buffer
): Promise<void> {
  if (stopping || !connection) {
    throw new Error('This Feishu conversation cannot receive files')
  }
  await connection.stageFile(externalId, mid, name, bytes)
}
