// @vitest-environment happy-dom
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { startWebNewBuildNotice } from './web-new-build-notice'

const session = vi.hoisted(() => ({
  publish: (_snapshot: { transport: string }): void => {},
  state: { activeClient: { connectionEpoch: 0 } }
}))
vi.mock('./web-runtime-session', () => ({
  webRuntimeState: session.state,
  subscribeWebRuntimeStatus: (listener: typeof session.publish) => {
    session.publish = listener
    return () => {}
  }
}))

const page = (entry: string): string =>
  `<script type="module" crossorigin src="./assets/${entry}"></script>
   <link rel="modulepreload" crossorigin href="./assets/web-runtime-session-_OTTDkye.js">`

const answers: ((html: string) => void)[] = []
let stop = (): void => {}

function openPage(entry: string): void {
  vi.spyOn(document.documentElement, 'outerHTML', 'get').mockReturnValue(page(entry))
  stop = startWebNewBuildNotice()
  connect()
}

function connect(): void {
  session.state.activeClient.connectionEpoch += 1
  session.publish({ transport: 'ready' })
}

async function answer(request: number, entry: string): Promise<void> {
  answers.at(request)?.(page(entry))
  await new Promise((resolve) => setImmediate(resolve))
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    () =>
      new Promise((resolve) => {
        answers.push((html) => resolve({ ok: true, text: () => Promise.resolve(html) }))
      })
  )
})

afterEach(() => {
  stop()
  toast.dismiss()
  answers.length = 0
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// Release builds name the entry web-<hash>.js; standalone web builds name it web-index-<hash>.js.
it('notices a new build of the released web client', async () => {
  openPage('web-rOf1A2uL.js')

  connect()
  await answer(0, 'web-rOf1A2uL.js')
  expect(toast.getToasts()).toEqual([])

  connect()
  await answer(1, 'web-Bx-9_kQz.js')
  expect(toast.getToasts()).toHaveLength(1)
})

it('keeps the notice when an older check answers last', async () => {
  openPage('web-index-CXfHwa_n.js')

  connect()
  connect()
  await answer(1, 'web-index-xR_O7ACQ.js')
  await answer(0, 'web-index-CXfHwa_n.js')

  expect(toast.getToasts()).toHaveLength(1)
})
