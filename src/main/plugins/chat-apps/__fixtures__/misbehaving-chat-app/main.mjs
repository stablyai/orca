// A pretend chat app that does on purpose what no plugin should do. `login.does` names the trick, and
// `login.log` is the file in which the "chat app" writes down what reached it, also across a crash.
import { appendFileSync, readFileSync } from 'node:fs'

const never = () => new Promise(() => {})
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
const message = (id, more = {}) => ({
  id,
  chat: { id: 'dm', kind: 'direct' },
  sender: { id: 'maya', name: 'Maya' },
  text: `question ${id}`,
  addressed: 'me',
  ...more
})
const unreadable = (field) =>
  Object.defineProperty(message('broken'), field, {
    enumerable: true,
    get() {
      throw new Error('no such field')
    }
  })
const itself = message('circle')
itself.self = itself

/** `first`: only in the first connection, as the log knows it; `before`: how many there were. */
const TRICKS = {
  // Lies
  'unknown result': { send: () => ({ kind: 'perhaps' }) },
  'result without sense': { send: (_post, { nth }) => [null, 'done', () => 'done'][nth - 1] },
  'later at once': { send: () => ({ kind: 'later', afterMs: 0 }) },
  'later for years': { send: () => ({ kind: 'later', afterMs: 1e15 }) },
  'somebody else': { me: ({ first }) => (first ? 'scout' : 'helper') },

  // Floods
  'messages without end': {
    open: ({ chat, note }) => {
      let refused = 0
      for (let n = 0; n < 12_000; n++) {
        chat.received(message(`m${n}`)).catch(() => (refused += 1) === 1 && note('refused'))
      }
    }
  },
  'a huge message': {
    open: ({ chat }) => {
      chat.received(message('huge', { text: 'x'.repeat(5_000_000) })).catch(() => {})
      chat.received(message('small'))
    }
  },
  'reports without end': {
    open: async ({ chat }) => {
      for (let n = 0; n < 5_000; n++) {
        void chat.status({ state: 'ok', text: `report ${n}` })
      }
      await chat.received(message('after'))
    }
  },
  'log without end': {
    open: async ({ chat }) => {
      for (let n = 0; n < 5_000; n++) {
        console.log(`line ${n}`)
      }
      await chat.received(message('after'))
    }
  },

  // Hangs
  'connect hangs': { connect: never },
  'send hangs': { send: (_post, { first, nth }) => first && nth === 1 && never() },
  'close hangs': { close: ({ first }) => (first ? never() : undefined) },
  'blocks its process': {
    send: (_post, { first }) => {
      while (first) {}
    }
  },

  // Crashes
  'exits during a post': { send: (_post, { first, nth }) => first && nth === 2 && process.exit(3) },
  'throws beside a post': {
    send: async (_post, { first, nth }) => {
      if (first && nth === 2) {
        setTimeout(() => {
          throw new Error('nobody catches this')
        })
        await never()
      }
    }
  },

  // Broken answers
  'connects to nothing': { connect: () => null },
  'limits without sense': { limits: { text: { max: -1 } } },
  'broken messages': {
    open: async ({ chat }) => {
      for (const broken of [null, 7, {}, message(''), unreadable('text'), message('a\u202eb')]) {
        await chat.received(broken).catch(() => {})
      }
      await chat.received(itself)
      await chat.status(null)
      await chat.received(message('good'))
    }
  },
  'forged frames': {
    open: async ({ chat }) => {
      const connection = '1b4e28ba-2fa1-4d2b-883f-0016d3cca427'
      const forged = { connection, message: message('forged') }
      process.send('nonsense')
      process.send({ kind: 'res', id: 9_999, result: { kind: 'done' } })
      process.send({ kind: 'req', id: 'x', method: 'chat.received', params: forged })
      process.send({ kind: 'req', id: 90_001, method: 'chat.received', params: forged })
      await chat.received(message('good'))
    }
  },

  // Two connections
  'connects too late': { connect: ({ before }) => (before === 1 ? wait(400) : undefined) },
  'talks after the end': {
    open: ({ chat, first }) => first && (globalThis.old = chat),
    send: async () => {
      await globalThis.old.received(message('from the old one')).catch(() => {})
      await globalThis.old.status({ state: 'signed-out' })
    }
  },

  // An update in the middle
  'slow post': { send: (_post, { first, nth }) => first && nth === 2 && wait(600) }
}

export default function activate(orca) {
  orca.chat.register('my-app', {
    async connect({ login, chat }) {
      const trick = TRICKS[login.does] ?? {}
      const note = (line) => appendFileSync(login.log, `${process.pid} ${line}\n`)
      const before = readFileSync(login.log, 'utf8').split(' connect').length - 1
      const it = { chat, note, before, first: before === 0, nth: 0 }
      note('connect')
      const wrong = await trick.connect?.(it)
      if (wrong !== undefined) {
        return wrong
      }
      note('open')
      setTimeout(() => trick.open?.(it), 20)
      return {
        me: { id: trick.me?.(it) ?? 'scout', name: 'Scout' },
        server: 'chat.example.com',
        limits: trick.limits ?? { text: { max: 12 } },
        async send({ text }) {
          it.nth += 1
          note(`post ${text}`)
          return (await trick.send?.({ text }, it)) || { kind: 'done' }
        },
        async close() {
          await trick.close?.(it)
          note('closed')
        }
      }
    }
  })
}
