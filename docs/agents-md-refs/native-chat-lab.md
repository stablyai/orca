# Native Chat Lab

A dev build of Orca whose agents are simulated, with a panel beside the chat that puts it in any state. The chat, its host code, journal, store and rendering are the real ones, so edits to chat code hot-reload here as in `pnpm dev`. To screenshot one component without Electron, use [component fixtures](./component-fixtures.md).

```bash
pnpm dev:chat-lab
pnpm dev:chat-lab --agent codex --scenario everything --theme light --width 480
```

| Option       | Values                                   | Default  |
| ------------ | ---------------------------------------- | -------- |
| `--agent`    | `claude`, `codex`, `grok` (ACP)          | `claude` |
| `--scenario` | an id from `scenarios/lab-scenarios.ts`  | `short`  |
| `--theme`    | `dark`, `light`, `system`                | `dark`   |
| `--width`    | chat width in pixels, or `full`          | `full`   |
| `--speed`    | a multiplier such as `0.5`, or `instant` | `1`      |
| `--no-panel` | hides the panel, for clean screenshots   |          |
| `--keep`     | keeps the temporary profile after exit   |          |

The bottom of the panel shows the command that reopens what you are looking at. Agents must add `ORCA_BACKGROUND_LAUNCH=1`.

## Using the panel

- A **conversation** opens a new chat and plays a script into it.
- An **action** joins the running turn, so actions stack: start sub-agents, then a background task, then a command. When the agent is idle, an action sends its own message first.
- Turn off **Work ends by itself** to keep work running until you finish or fail it under **Running now**.
- **Keep the turn open** stops a turn from ending when its script does.
- Messages you type get the **Reply to me with** action. Stop, approve, answer, queue and steer all work.

## How it works

`launch/start-lab.mjs` starts the normal dev app with a temporary home and profile, and points Orca's agent command overrides at `agent/lab-agent-entry.ts`. That program speaks each agent's own protocol over stdio: Claude's stream-json, Codex's app-server and Grok's ACP. Nothing above the agent process is replaced, and no network model, credential or real chat is involved.

The Vite plugin in `launch/` adds the panel to the page and relays its commands to the agent process. The lab lives under `tests/`, which packaging leaves out, and no file in `src/` refers to it.

## Adding a scenario or an action

Scenarios are typed scripts in `tests/tools/native-chat-lab/scenarios/`. Add one to `LAB_SCENARIOS` and it appears in the panel and as a `--scenario` value:

```ts
{
  id: 'edit-while-building',
  label: 'Edit while building',
  description: 'A file edit during a background build',
  play: (chat) =>
    chat.user('Build it, and fix the total.', async (turn) => {
      await turn.background({ command: 'pnpm build', description: 'Full build', ms: 20_000 })
      await turn.tool({ tool: 'command', command: 'pnpm test' }, { ms: 3000, fails: true })
      await turn.say('One test fails. I will fix it.')
    })
}
```

Wrap calls in `Promise.all` to overlap them, and in `chat.instantly` to build history without waiting. Buttons are the same scripts, in the `lab-*-actions.ts` files. `lab-script.ts` lists everything a turn can do.

A new chat picks up script and protocol changes; the app does not need a restart.

If the chat supports a new provider event, encode it in the matching `agent/*-wire.ts`, copying a recorded frame rather than inventing one.
