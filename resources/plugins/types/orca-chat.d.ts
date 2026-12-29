// Author typings for a plugin that connects a chat app (`contributes.chatApps`).
// Type-only: `import type { ChatApp } from 'orca/chat'`; there is no runtime module.
// A trial, not version 1: only Orca's own test builds read it. All of this can still change, and a
// plugin written for the trial is refused once the trial is over.

/* oxlint-disable typescript/consistent-type-definitions -- each optional part adds to these interfaces */

declare module 'orca/chat' {
  /** `orca plugin types` adds this to `OrcaWorkerApi`. */
  export type ChatWorkerApi = {
    readonly chat: {
      /** `id` is the one in `contributes.chatApps`. Call it once, inside `activate`. */
      register(id: string, app: ChatApp): void
    }
  }

  // What every plugin needs. Orca and a plugin ignore fields they do not know in what they pass
  // each other. Only in orca-plugin.json does Orca refuse them.

  // What `connect` throws is shown to the person, so throw words for people, not "fetch failed". For a
  // login that is wrong, first `status({ state: 'signed-out' })`, then throw.

  export interface ChatApp {
    connect(input: {
      account: string // a random key for this login; start your storage keys with it
      login: Login // what the person typed, by the key of the field
      seen?: Seen // left out until Orca took a first message: it cannot tell what was missed
      chat: Chat // may be used at once, also before `connect` has returned
      signal: AbortSignal // only while connecting; then `close` ends everything
    }): Promise<Connection>
  }
  export type Login = Record<string, string>
  /** What Orca has from before. Fetch each chat again from the time named here, with the messages of
   *  that very time, and pass them on, oldest first. Orca drops the ones it knows. */
  export interface Seen {
    since?: number // for a chat that is not in the list; from the first message Orca ever took
    chats: Record<string, { message: string; sentAt?: number } | undefined> // the newest of each
  }

  export interface Connection {
    me: Person // who the bot is, with the same id as when it writes
    // Its address, if the app runs on many servers. Without it two bots with the same id on two of them
    // are one to Orca.
    server?: string
    limits: Limits // what Orca must know before it sends
    send(post: Outgoing, signal: AbortSignal): Promise<ChatResult<Sent>>
    close(): Promise<void>
  }
  export interface Limits {
    text: TextLimits
  }
  export interface TextLimits {
    // Of the Markdown that Orca gives you, not of what you make of it. Orca halves a post that is
    // answered with `too-long`.
    max: number
    countIn?: 'characters' | 'bytes' // characters, unless you say bytes
  }

  export interface Chat {
    // the calls to Orca
    // In the order of the calls. A promise, for example while a name is looked up, holds back the
    // ones after it; if it fails, Orca connects again. It resolves once Orca has the message for good,
    // so confirm it to the app only then. If it rejects, pass the message on again.
    received(message: Incoming | Promise<Incoming>): Promise<void>
    // Orca connects again by itself after `disconnected`: it closes this connection and calls
    // `connect`, so write no loop for it, and report no hiccup of a few seconds. `signed-out` waits for
    // a new login, `blocked` for the owner, such as when another program uses the bot. A connection is
    // `ok` once `connect` has returned; say it only to take back what you said.
    status(report: {
      state: 'ok' | 'disconnected' | 'signed-out' | 'blocked'
      text?: string // only the owner sees it
    }): Promise<void>
  }

  export interface Incoming {
    id: string // the lasting id the app gives the message, its own in the whole chat
    chat: Place
    thread?: string
    sender: Person
    // Milliseconds since 1970, undefined if the app does not say. Orca needs it here and in `Sent` to
    // know what was written after a question: without both only a reply (`replyTo`) answers one.
    sentAt: number | undefined
    text: string // only the sender's own words, without the mention of the bot
    // What the sender passed on, never in `text`: there it could answer a question or allow
    // something. Orca takes no message without it: [] if there is nothing.
    forwarded: Quote[]
    // By the sender's own words; in a direct chat 'me'. In a group Orca answers only 'me', and what goes
    // on in a thread or as a reply to the bot.
    addressed: 'me' | 'others' | 'nobody'
    // The message it answers, only if the person picked it. Its id must be stated: only a reply that
    // names the post of Orca can allow, deny or stop where the app has no buttons.
    replyTo?: Quote & { id: string | undefined }
    threadStart?: Quote & { id: string } // the first message of its thread; the bot reads it once
  }
  export interface Outgoing {
    id: string // a UUID, the same if Orca tries again
    chat: string
    thread?: string
    replyTo?: string // the question, only in groups; open a thread there if the app has them
    // Markdown: bold, italic, struck, code, code blocks, links, quotes and lists. Headings and tables
    // come as such text, unless `rich` names them. Orca has put a sign that nobody sees behind each "@",
    // so that names ring nobody. Empty only if the post has files.
    text: string
  }
  // A direct chat is one that nobody else can read. Once somebody joins, tell Orca at once with
  // `chatChanged`, and say `group` with each message from then on, also when only two are left. For Orca
  // the direct chat is over then and a new group begins: nothing private goes there any more, and the
  // bot answers only if it is named. What Orca has handed to `send` or `edit` by then it cannot take
  // back, so look once more who is there right before you post, and answer `never` if it changed. If
  // the app does not say who joins, call every chat that can grow a group from the start.
  export interface Place {
    id: string
    kind: 'direct' | 'group'
    name?: string // of a group: without it people and the bot can only name it by its id
  }
  export interface Person {
    id: string
    name?: string
    bot?: true // if the app says so; two bots that count as people can go on answering each other
  }
  export interface Quote {
    // words of somebody else
    // Both ids are left out if the app does not say. In `replyTo` also if it is of another chat.
    id?: string
    sender?: Partial<Person>
    text?: string
  }
  export interface MessageAt {
    chat: string
    thread?: string
    message: string
  } // points at one message

  export interface ChatAppEntry {
    // in orca-plugin.json, contributes.chatApps
    id: string
    name: string
    chatApi: 'trial-2' // Orca refuses every other one: a plugin for a trial never runs in a later Orca
    fields?: Field[] // what the person types in, e.g. server and token
  }
  export interface Field {
    key: string
    title: string
    description?: string
    secret?: boolean // set it for each token and password: Orca shows every other field again later
  }

  // later: it was not sent for sure, or the app knows `Outgoing.id` and never posts it twice.
  // unknown: it may have been sent, such as when the answer did not come. Orca does not send it again.
  // gone: the thread, or the message it answers, was deleted. Orca then sends an answer without them.
  export type Result<Got = unknown> =
    | ({ kind: 'done' } & Got)
    | { kind: 'later'; afterMs?: number }
    | { kind: 'never'; why: 'expired' | 'too-long' | 'gone' | 'refused'; text?: string }
    | { kind: 'unknown' } // also when the function throws or takes too long

  // For what is done in a chat. moved: the group has this new id now, and nothing was done; see below.
  export type ChatResult<Got = unknown> = Result<Got> | { kind: 'moved'; to: string }

  export interface Sent {
    // Undefined if the app does not say. Without it the post cannot be edited or taken away, and a reply
    // to it answers nothing.
    id: string | undefined
    // The thread it is in now. If the app opens a thread for replies only, such as under a post in a
    // channel, leave it out until the post is in one.
    thread?: string
    sentAt: number | undefined // by the clock that Incoming.sentAt has; see there
  }

  // Optional parts. Each adds to the types above; leave out what the app cannot do.

  // A "working" post, for apps with `edit` and `remove`. Orca takes it away when the answer comes.
  // Leave `edit` out if the app cannot post without a sound: `edit` is what asks for this post.

  export interface Connection {
    edit?(at: MessageAt, change: Change, signal: AbortSignal): Promise<ChatResult>
  }
  export interface Change {
    text: string // Markdown, as in Outgoing; always the whole post, not only what is new
  }
  export interface Outgoing {
    working?: true
  } // edited and removed later: return its id

  // Take a post away.

  export interface Connection {
    remove?(at: MessageAt, signal: AbortSignal): Promise<ChatResult>
  }

  // A sign that the bot is on it, on the question. Renew one that fades until `on` is false.

  export interface Connection {
    busy?(at: MessageAt, on: boolean, signal: AbortSignal): Promise<ChatResult> // at: the question
  }

  // Files in. `download` writes one to `path`; `at` is the message that brought it.

  export interface Incoming {
    files?: IncomingFile[]
  }
  export interface Quote {
    files?: IncomingFile[]
  }
  export interface IncomingFile {
    id: string
    name: string
  }

  export interface Connection {
    download?(
      file: { id: string; at: MessageAt; path: string; maxBytes: number },
      signal: AbortSignal
    ): Promise<ChatResult> // never, too-long: it has more than maxBytes
  }

  // Files out. One file for each post, with an empty text.

  export interface Limits {
    files?: { maxBytes: number }
  }
  export interface Outgoing {
    files?: { name: string; path: string }[]
  }

  // Tables, headings and tags.

  export interface TextLimits {
    rich?: ('tables' | 'headings')[] // what the app can show besides the simple text
    // Without it the names in a text ring nobody, and no `tags` come.
    mentions?: true
  }
  // Where a text names a person. Counted like a JavaScript string (UTF-16), as Telegram does it:
  // text.slice(offset, offset + length) is '@Maya Lind'. In a post, put in the tag of your app
  // before you change anything else, the last one first. All other text is plain words.
  export interface Tag {
    offset: number
    length: number
    person: string // the id
  }
  export interface Outgoing {
    tags?: Tag[] // in order; only people whom Orca knows from this chat
  }
  export interface Incoming {
    tags?: Tag[] // only what the app itself calls a tag, never one read out of the text
  }

  // Earlier messages. Orca asks when the bot is named in a group, and goes on without after 2 seconds.

  export interface Connection {
    history?(
      // before: a message id. Orca leaves out what is not of exactly this chat and thread; without a
      // thread, what is in one.
      asked: { chat: string; thread?: string; before?: string; limit: number },
      signal: AbortSignal
    ): Promise<ChatResult<{ messages: Incoming[] }>> // the last ones, oldest first, also those of the bot
  }

  // Buttons: for a choice, to allow or deny something, and to stop the work. With more of them than
  // `max` people reply with the number or the words, also to allow, deny or stop. A plugin may play
  // buttons, for example with reactions: then `Press.id` is the id of the reaction. The same press may
  // come again, also after a restart.
  // This part may change: no app that wants its answer within seconds has used it yet.

  export interface Limits {
    buttons?: ButtonLimits
  }
  export interface ButtonLimits {
    max: number
  }
  export interface Outgoing {
    buttons?: Button[]
  }
  export interface Change {
    buttons: Button[]
  } // all that the post has from now on
  export interface Button {
    id: string // at most 40 plain characters; give it back unchanged
    label: string // a long one also stands in the text of the post
    style?: 'good' | 'bad' // for example Allow and Deny
  }

  export interface Chat {
    // Answers within 2 seconds. Apply all of it at once: some apps allow it only now. If it rejects,
    // tell the person to try again, and never show it as a yes.
    pressed?(press: Press): Promise<PressAnswer>
  }
  export interface Press {
    id: string // of this press, so that a repeated one counts once
    at: MessageAt // the post with the button
    button: string
    sender: Person
  }
  export interface PressAnswer {
    note?: string // only for this person; leave it out where others would read it
    post?: Change // the whole post from now on
  }

  // A group gets a new id, for example when it grows. For Orca it stays the same group: who may ask,
  // its conversations and the answers that wait. Say so with `chatChanged` before the first message
  // with the new id, or as the answer to a call in that chat; as often as the app says it. Of these
  // calls Orca repeats only `send` and `isMember`, with the new id: the messages of before are not
  // there. Threads keep their ids; if one is not there any more, answer `gone`. Orca takes only a group that it had a
  // message from, and only a new id that it never saw, at most 20 times for one group.
  // Orca does nothing yet when the bot joins or leaves.

  export interface Chat {
    chatChanged?(change: ChatChange): Promise<void>
  }
  export type ChatChange =
    | { what: 'grown'; chat: Place & { kind: 'group' } } // somebody joined this chat of two
    | { what: 'moved'; from: string; chat: Place & { kind: 'group' } } // from: the old id
    | { what: 'joined'; chat: Place; by?: Person } // by: who brought the bot in
    | { what: 'left'; chat: Place }

  // Sign in with a QR code, a link or a code. The fields of the entry come first, if it has any.
  // `show` replaces what was shown, `ask` waits for the person: without fields only for "Continue".
  // Both may stand there at once; what comes first counts, and an open `ask` ends with `signIn`.
  // A new `ask` ends the one before with an error. After 15 minutes, or when the window closes,
  // `signal` fires and nothing is saved; Orca saves the login once it has connected with it. What it
  // throws is shown. Everything in the login is secret, except a field of the entry that is not:
  // never show or log it. At most 16 values of 8,192 characters.

  export interface ChatApp {
    signIn?(input: {
      name: string // of the bot in Orca, for an app that makes a new one here
      fields: Login // what was typed into the fields of the entry
      before?: Login // the old login, when signing in again; it must be the same bot
      show(step: SignInStep): Promise<void> // fails if Orca cannot show it
      ask(question: { fields?: Field[] }): Promise<{ values: Login }>
      signal: AbortSignal
    }): Promise<{
      login: Login // what `connect` gets
      // Who signed in, with the id they have as a sender, never the bot; else a code asks for it.
      // Orca believes the plugin here, and takes it only for an account without an owner.
      owner?: Omit<Person, 'bot'>
    }>
  }
  export interface SignInStep {
    qr?: string // the content, at most 1,000 characters; Orca draws it
    link?: string // a web address
    code?: string // to type in on the phone
    text?: string
    until?: number // when it runs out, in milliseconds since 1970; then Orca hides it, so show a new one
  }

  // The bot writes first: to the owner, to people on Who can ask, and to groups that the owner is in
  // or that are on Who can ask. Orca keeps to this, whatever `find` brings.

  export interface Limits {
    writesFirst?: true // `send` works without a question; such a post has no `replyTo`
  }
  export interface Connection {
    // The chat of two with somebody, also when it is there already. Leave it out if the bot can only
    // write to people who wrote first; Orca knows their chats. Answer `never` with a reason for one
    // that cannot be opened. The id is the one that messages from this chat have. In an app that knows
    // it only after the first post, the id of the person can stand for the chat in both, if no other chat
    // can have the same id.
    openDirect?(asked: { person: string }, signal: AbortSignal): Promise<Result<{ chat: string }>>
  }

  // Find people and groups, and say who is in them. Each has 5 to 10 seconds. Whom the bot may write
  // to and what somebody may see is for Orca to decide: answer what the app says.

  export interface Connection {
    // At most 50 of each, the best ones first, only groups that the bot is in, and the same ids as in
    // messages. Leave it out if the app cannot search: Orca knows whom it has seen. An empty `text`
    // may come one day: then answer the most likely ones, or none.
    find?(
      asked: { text: string; want: 'people' | 'groups' },
      signal: AbortSignal
    ): Promise<Result<{ people?: Person[]; chats?: (Place & { kind: 'group' })[] }>>
    // Whether the person is in the group now. `never` if the bot is not in it any more. Without it, or
    // without a clear answer, the bot writes first only in groups on Who can ask.
    isMember?(
      asked: { person: string; chat: string },
      signal: AbortSignal
    ): Promise<ChatResult<{ member: boolean }>>
  }
  export interface Person {
    handle?: string // such as @maya, to tell two Mayas apart
  }

  // Orca does not call the parts below yet.

  // Forms: several questions at once.

  export interface ButtonLimits {
    forms?: number // most questions
  }
  export interface Button {
    form?: true // pressing it brings a form
  }
  export interface PressAnswer {
    form?: Question[] // show it now
  }
  export interface Press {
    answers?: { question: string; picked?: string[]; typed?: string }[] // when a form is sent
  }

  export interface Question {
    id: string
    text: string
    options?: { id: string; label: string; detail?: string }[]
    several?: true // more than one may be picked
    typed?: true // own words are allowed
  }

  // A note for one person in a group.

  export interface Limits {
    onlyFor?: true
  }
  export interface Outgoing {
    onlyFor?: string
  } // the id of the one person who may see it

  // Reactions.

  export interface Connection {
    react?(at: MessageAt, emoji: string, on: boolean, signal: AbortSignal): Promise<ChatResult>
  }
  export interface Chat {
    reacted?(reaction: {
      id?: string // of this reaction, if the app has one
      at: MessageAt
      emoji: string
      sender: Person
    }): Promise<void>
  }

  // A person edits or deletes a message.

  export interface Chat {
    changed?(change: { edited: Incoming } | { deleted: MessageAt }): Promise<void>
  }

  // A login that renews itself.

  export interface Chat {
    saveLogin?(login: Login): Promise<void>
  }

  // Worth one line each.

  export interface Incoming {
    replyNote?: string
    link?: string
  }
  export interface Outgoing {
    replyNote?: string
    title?: string
  }
  export interface MessageAt {
    replyNote?: string
  }
  export interface Press {
    replyNote?: string
  }
  export interface Person {
    picture?: string
  }
  export interface Limits {
    repeatSafeMs?: number
  }
}
