import type { TerminalQuickCommand } from '#shared/terminal/quick-commands/terminal-quick-command-types'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { GamepadEmptyWheel, GamepadHoldHint, GamepadNotice } from './GamepadOverPane'
import { GamepadWheel } from './GamepadWheel'

function command(id: string, label: string, text: string): TerminalQuickCommand {
  return { id, label, command: text, appendEnter: true }
}

const COMMANDS = [
  command('1', 'Continue', 'Continue'),
  command('2', 'Run tests', 'Run the related tests and fix what fails'),
  command('3', 'Explain', 'Explain what you just did in plain language'),
  command('4', 'Another way', 'Try a different approach'),
  command('5', 'Commit', 'Commit the changes. Do not push'),
  command('6', 'Simplify', 'Keep the behavior and make this simpler'),
  command('7', 'Review without editing', 'Review the changes critically. Do not edit yet'),
  command('8', 'What is next?', 'List what is left in priority order. Do not start yet')
]

const ON_PANE = { target: 'Claude Code', box: { left: 0, top: 0, width: 608, height: 448 } }

// The transform keeps the fixed overlay inside the captured frame.
const frame = (children: React.ReactNode) => <div className="h-112 transform-gpu">{children}</div>

/** The liquid moves by itself, so a capture waits until it has stopped. */
async function untilStill(element: HTMLElement): Promise<void> {
  const drop = element.querySelector('[data-wheel-drop]')
  let last = ''
  for (let still = 0; still < 5;) {
    await new Promise(requestAnimationFrame)
    const now = ['x', 'y', 'width']
      .map((name) => Number(drop?.getAttribute(name)).toFixed(1))
      .join()
    still = now === last ? still + 1 : 0
    last = now
  }
}

export const single = defineFixture({
  width: 640,
  render: () =>
    frame(
      <GamepadWheel {...ON_PANE} commands={COMMANDS.slice(0, 1)} slot={null} phase="choosing" />
    )
})

export const four = defineFixture({
  width: 640,
  render: () =>
    frame(<GamepadWheel {...ON_PANE} commands={COMMANDS.slice(0, 4)} slot={1} phase="loaded" />),
  interact: untilStill
})

export const choosing = defineFixture({
  width: 640,
  render: () => frame(<GamepadWheel {...ON_PANE} commands={COMMANDS} slot={2} phase="choosing" />),
  interact: untilStill
})

export const loaded = defineFixture({
  width: 640,
  render: () => frame(<GamepadWheel {...ON_PANE} commands={COMMANDS} slot={6} phase="loaded" />),
  interact: untilStill
})

export const empty = defineFixture({
  width: 640,
  render: () => frame(<GamepadEmptyWheel box={ON_PANE.box} />)
})

export const holdEscape = defineFixture({
  width: 640,
  render: () => frame(<GamepadHoldHint box={ON_PANE.box} />)
})

export const asks = defineFixture({
  width: 640,
  render: () =>
    frame(<GamepadNotice tone="asks" subject="web · login-fix" text="needs an answer" opens />)
})

export const finished = defineFixture({
  width: 640,
  render: () => frame(<GamepadNotice tone="done" subject="web · docs" text="finished" opens />)
})
