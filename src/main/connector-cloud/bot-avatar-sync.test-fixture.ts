import { crc32, deflateSync } from 'node:zlib'
import { localBotHomeFilesystem } from '../bots/bot-home'
import { readBotSlackIconShown, writeBotSlackIconShown } from '../bots/bot-slack-icon-store'
import { BotSlackIconShownRecords } from '../bots/bot-slack-icon-shown'

export function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const framed = Buffer.alloc(12 + data.length)
  framed.writeUInt32BE(data.length, 0)
  body.copy(framed, 4)
  framed.writeUInt32BE(crc32(body), 8 + data.length)
  return framed
}

// A real, blank square PNG: what a window's drawing is to the store; its size tells drawings apart.
export function squarePng(size: number): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header.set([8, 6, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc(size * (1 + size * 4)))),
    chunk('IEND', Buffer.alloc(0))
  ])
}

// The real record of what the cloud last took, kept beside the drawings, so a new sync reads it as a restart does.
export function shownIn(folder: string): { shownRecords: BotSlackIconShownRecords } {
  return {
    shownRecords: new BotSlackIconShownRecords({
      read: (botId) => readBotSlackIconShown(localBotHomeFilesystem, folder, botId),
      write: (botId, shown) => writeBotSlackIconShown(localBotHomeFilesystem, folder, botId, shown),
      exists: () => true
    })
  }
}
