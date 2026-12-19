import initCompiler, {
  TypstCompilerBuilder,
  type TypstCompiler
} from '@myriaddreamin/typst-ts-web-compiler'
import compilerWasmUrl from '@myriaddreamin/typst-ts-web-compiler/wasm?url'
import initRenderer, {
  CreateSessionOptions,
  TypstRendererBuilder,
  type TypstRenderer
} from '@myriaddreamin/typst-ts-renderer'
import rendererWasmUrl from '@myriaddreamin/typst-ts-renderer/wasm?url'
import geistRegular from '@/assets/fonts/typst/Geist-Regular.ttf?url'
import geistBold from '@/assets/fonts/typst/Geist-Bold.ttf?url'
import geistItalic from '@/assets/fonts/typst/Geist-Italic.ttf?url'
import geistBoldItalic from '@/assets/fonts/typst/Geist-BoldItalic.ttf?url'
import math from '@/assets/fonts/typst/NewCMMath-Regular.otf?url'
import mono from '@/assets/fonts/typst/DejaVuSansMono.ttf?url'
import { typstErrorMessage } from './typst-diagnostics'
import { addTypstPackages, type TypstPackages } from './typst-packages'
import type { TypstWorkerRequest, TypstWorkerResponse } from './typst-worker-protocol'

const FONTS = [geistRegular, geistBold, geistItalic, geistBoldItalic, math, mono]
const MAIN = '/main.typ'
const MAX_SVG_CHARS = 4_000_000
// typst.ts's parts: the drawing, its shared shapes and its CSS, without its script.
const SVG_PARTS = 1 | 2 | 4

type Engine = { compiler: TypstCompiler; renderer: TypstRenderer; packages: TypstPackages }

async function load(url: string): Promise<Uint8Array> {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`Typst asset failed to load (${response.status})`)
  }
  return new Uint8Array(await response.arrayBuffer())
}

async function createEngine(): Promise<Engine> {
  const [compilerWasm, rendererWasm, ...fonts] = await Promise.all(
    [compilerWasmUrl, rendererWasmUrl, ...FONTS].map(load)
  )
  await Promise.all([
    initCompiler({ module_or_path: compilerWasm }),
    initRenderer({ module_or_path: rendererWasm })
  ])
  const builder = new TypstCompilerBuilder()
  // SECURITY: agent-written source reads only unpacked packages, held in this worker's memory.
  const packages = await addTypstPackages(builder, (state) =>
    reply({ type: state === 'started' ? 'downloading' : 'ready' })
  )
  for (const font of fonts) {
    await builder.add_raw_font(font)
  }
  return {
    compiler: await builder.build(),
    renderer: await new TypstRendererBuilder().build(),
    packages
  }
}

function draw({ compiler, renderer }: Engine, { id, source }: TypstWorkerRequest) {
  compiler.reset()
  compiler.add_source(MAIN, source)
  const { result } = compiler.compile(MAIN, null, 'vector', 1)
  const options = new CreateSessionOptions()
  options.format = 'vector'
  options.artifact_content = result
  const session = renderer.create_session(options)
  try {
    const svg = renderer.svg_data(session, SVG_PARTS)
    if (svg.length > MAX_SVG_CHARS) {
      throw new Error('The drawing is too large to show here.')
    }
    return { type: 'drawn', id, svg, width: session.doc_width, height: session.doc_height } as const
  } finally {
    session.free()
  }
}

const reply = (response: TypstWorkerResponse): void => self.postMessage(response)
const engine = createEngine()
engine.then(
  () => reply({ type: 'ready' }),
  () => {}
)

self.onmessage = ({ data }: MessageEvent<TypstWorkerRequest>): void => {
  let failure: string | null = null
  engine
    .then((loaded) => {
      loaded.packages.startDraw()
      try {
        reply(draw(loaded, data))
      } catch (error) {
        failure = loaded.packages.failure()
        throw error
      }
    })
    .catch((error: unknown) =>
      reply({
        type: 'failed',
        id: data.id,
        message: failure ?? typstErrorMessage(error),
        passing: failure !== null
      })
    )
}
