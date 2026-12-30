# A plugin that connects a chat app

`orca plugin types` writes this page beside the types. Everything else stands in `index.d.ts` here.

Two things to know before you start. Orca runs a plugin with a chat app only after we have read that very
version, see [Before others can use it](#before-others-can-use-it). And this is still a trial: the types
can change, and a plugin then needs an update.

The manifest, `orca-plugin.json`. No capability is needed.

```json
{
  "manifestVersion": 2,
  "publisher": "example",
  "execution": "trusted-worker",
  "id": "my-chat",
  "name": "My Chat",
  "version": "0.1.0",
  "engines": { "orca": ">=FIRST_ORCA" },
  "main": "main.ts",
  "contributes": {
    "chatApps": [
      {
        "id": "my-chat",
        "name": "My Chat",
        "chatApi": "trial-2",
        "fields": [
          { "key": "server", "title": "Server address", "description": "https://chat.example.com" },
          { "key": "token", "title": "Bot token", "secret": true }
        ]
      }
    ]
  }
}
```

The whole plugin, `main.ts`, for an invented app that answers `GET /events` once something happens:

```ts
import type { OrcaWorkerApi } from 'orca/worker'

type Message = {
  id: string
  room: { id: string; name: string; direct: boolean } // direct: nobody can join it later
  from: { id: string; name: string; isBot: boolean }
  time: number
  text: string
  answers?: string
}

export default function activate(orca: OrcaWorkerApi) {
  orca.chat.register('my-chat', {
    async connect({ login, seen, chat, signal }) {
      const call = (path: string, over: AbortSignal, body?: object) =>
        fetch(`${login.server}${path}`, {
          method: body ? 'POST' : 'GET',
          headers: { Authorization: `Bearer ${login.token}` },
          body: body && JSON.stringify(body),
          signal: over
        })
      const answer = await call('/me', signal).catch(() => {
        throw new Error('My Chat does not answer at this address.')
      })
      if (answer.status === 401) {
        await chat.status({ state: 'signed-out', text: 'My Chat does not know this token.' })
        throw new Error('My Chat does not know this token.')
      }
      const me = (await answer.json()) as { id: string; name: string }
      const life = new AbortController()

      const listen = async () => {
        // What came while Orca was off; Orca drops what it has already.
        let since = Math.min(
          seen?.since ?? Date.now(),
          ...Object.values(seen?.chats ?? {}).map((last) => last?.sentAt ?? Infinity)
        )
        while (!life.signal.aborted) {
          const news = await call(`/events?since=${since}`, life.signal)
          for (const message of (await news.json()) as Message[]) {
            if (message.from.id === me.id) {
              since = message.time // never the bot's own
              continue
            }
            const isDirect = message.room.direct
            const isNamed = message.text.includes(`@${me.name}`)
            await chat.received({
              id: message.id,
              chat: {
                id: message.room.id,
                name: message.room.name,
                kind: isDirect ? 'direct' : 'group'
              },
              sender: { ...message.from, bot: message.from.isBot || undefined },
              sentAt: message.time,
              text: message.text.replaceAll(`@${me.name}`, '').trim(),
              forwarded: [], // this app has none; else never put them into `text`
              addressed: isDirect || isNamed ? 'me' : 'nobody',
              replyTo: message.answers ? { id: message.answers } : undefined
            })
            since = message.time // only now: Orca has it
          }
        }
      }
      // Orca connects again by itself.
      listen().catch(async () => {
        if (!life.signal.aborted) await chat.status({ state: 'disconnected' })
      })

      return {
        me,
        server: login.server,
        limits: { text: { max: 4000 } },
        async send(post, over) {
          const said = await call('/messages', over, {
            room: post.chat,
            text: post.text,
            answers: post.replyTo
          })
          if (said.status === 429) return { kind: 'later', afterMs: 5000 }
          if (said.status === 413) return { kind: 'never', why: 'too-long' }
          if (said.status >= 500) return { kind: 'unknown' } // it may be there
          if (!said.ok) return { kind: 'never', why: 'refused', text: await said.text() }
          const sent = (await said.json()) as { id: string; time: number }
          return { kind: 'done', id: sent.id, sentAt: sent.time }
        },
        async close() {
          life.abort()
        }
      }
    }
  })
}
```

## Who does what

| Your plugin                                                     | Orca                                          |
| --------------------------------------------------------------- | --------------------------------------------- |
| Passes on every message of people, in every chat                | Decides who may ask, and says no              |
| Leaves out its own posts, edits, and what the app itself writes | Starts, continues and stops the work          |
| Joins when invited, if the app wants that                       | Asks for the pair code, keeps the owner       |
| Sets `replyTo` and `sentAt`: a typed answer counts by them      | Takes numbers, words and buttons as answers   |
| Turns the Markdown into what the app shows                      | Cuts long answers, keeps names from ringing   |
| Says what became of each post                                   | Sends again what is `later`, with the same id |
| Tells at once that somebody joined a direct chat                | Stops there for good, and tells the owner     |
| Fetches what came since `seen`, by times and ids of the app     | Drops what it knows                           |

## Add when the app can

- `edit` and `remove`: a "Working on it…" post. Without them nobody can stop the work from the chat.
- `limits.buttons` and `chat.pressed`. Without them people reply with the number, a word, or "stop".
- `download` and `limits.files`, `history`, `busy`, `signIn`, `limits.writesFirst`, `find`, `isMember`.

## Try it

Until we have read your plugin, only an Orca built from its source runs it. Follow
[Contributing](https://github.com/stablyai/orca/blob/main/.github/CONTRIBUTING.md) and set
`ORCA_CHAT_APP_PLUGINS=main` in the environment when you build and start it.

`orca plugin validate .`, then `orca plugin dev load .`; the app stands under Connectors of a bot. Use a bot
and a chat made for it. For the types of Node, `npm i -D @types/node` and write
`/// <reference types="node" />` as the first line of `main.ts`.

## Before others can use it

Such a plugin reads the chats of people and tells their bot what to do, so we read every version before
Orca runs it. The rules:

- **We can read all of it.** Publish the source. If you ship a bundled file, we have to be able to build
  the same file from that source. Nothing minified, compiled or loaded later.
- **It talks to the chat app, or to a server the person runs.** Not to a server of yours, also not for
  statistics, errors or signing in.
- **It does not update itself** and runs no code that it downloads. A new version is a new release.
- **It says truthfully who wrote.** Orca lets people use a bot by the sender ids your plugin passes on.

We look at where messages, logins and files go, at how the plugin knows who wrote a message, at each package
it brings along, and at what changed since the last version. Then we try it.

To ask for it, list the plugin as any other, see
[Writing an Orca plugin](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-authoring.md). People
read each version, so it takes time, and we cannot promise how much. Until then your last checked version
stays the one people get. If we find a problem later, we stop that version and say why on its page.
