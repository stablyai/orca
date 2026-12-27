import qoderUrl from '../../../../../shared/agent-icons/qoder.png?url'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import mimoCodeUrl from '../../../../../shared/agent-icons/mimo-code.png?url'
import minimaxCodeUrl from '../../../../../shared/agent-icons/minimax-code.png?url'
import anteUrl from '../../../../../shared/agent-icons/ante.png?url'
import traeUrl from '../../../../../shared/agent-icons/trae.png?url'
import primeAgentUrl from '../../../../../shared/agent-icons/prime-agent.png?url'
import geminiUrl from '../../../../../shared/agent-icons/gemini.png?url'
import antigravityUrl from '../../../../../shared/agent-icons/antigravity.png?url'
import gooseUrl from '../../../../../shared/agent-icons/goose.png?url'
import ampUrl from '../../../../../shared/agent-icons/amp.png?url'
import kiroUrl from '../../../../../shared/agent-icons/kiro.png?url'
import crushUrl from '../../../../../shared/agent-icons/crush.png?url'
import augUrl from '../../../../../shared/agent-icons/aug.png?url'
import autohandUrl from '../../../../../shared/agent-icons/autohand.png?url'
import clineUrl from '../../../../../shared/agent-icons/cline.png?url'
import freebuffUrl from '../../../../../shared/agent-icons/freebuff.png?url'
import codebuffUrl from '../../../../../shared/agent-icons/codebuff.png?url'
import commandCodeUrl from '../../../../../shared/agent-icons/command-code.png?url'
import continueUrl from '../../../../../shared/agent-icons/continue.png?url'
import cursorUrl from '../../../../../shared/agent-icons/cursor.png?url'
import kimiUrl from '../../../../../shared/agent-icons/kimi.png?url'
import mistralVibeUrl from '../../../../../shared/agent-icons/mistral-vibe.png?url'
import qwenCodeUrl from '../../../../../shared/agent-icons/qwen-code.png?url'
import rovoUrl from '../../../../../shared/agent-icons/rovo.png?url'
import hermesUrl from '../../../../../shared/agent-icons/hermes.png?url'
import devinUrl from '../../../../../shared/agent-icons/devin.png?url'
import museUrl from '../../../../../shared/agent-icons/muse.png?url'
import zcodeUrl from '../../../../../shared/agent-icons/zcode.png?url'
import openclawUrl from '../../../../../shared/agent-icons/openclaw.png?url'
import dshUrl from '../../../../../shared/agent-icons/dsh.png?url'
import reasonixUrl from '../../../../../shared/agent-icons/reasonix.png?url'
import jcodeUrl from '../../../../../shared/agent-icons/jcode.png?url'
import codebuddyUrl from '../../../../../shared/agent-icons/codebuddy.png?url'
import doubaoUrl from '../../../../../shared/agent-icons/doubao.png?url'
import atomcodeUrl from '../../../../../shared/agent-icons/atomcode.png?url'

// Bundle favicons for offline/Google-blocked regions (#8451); shared/agent-icons also supplies mobile-agent-icon-assets.ts.
export const AGENT_FAVICON_ASSETS: Partial<Record<TuiAgent, string>> = {
  'mimo-code': mimoCodeUrl,
  'minimax-code': minimaxCodeUrl,
  ante: anteUrl,
  trae: traeUrl,
  'prime-agent': primeAgentUrl,
  qoder: qoderUrl,
  'qoder-cn': qoderUrl,
  gemini: geminiUrl,
  antigravity: antigravityUrl,
  goose: gooseUrl,
  amp: ampUrl,
  kiro: kiroUrl,
  crush: crushUrl,
  aug: augUrl,
  autohand: autohandUrl,
  cline: clineUrl,
  codebuff: codebuffUrl,
  freebuff: freebuffUrl,
  'command-code': commandCodeUrl,
  continue: continueUrl,
  cursor: cursorUrl,
  kimi: kimiUrl,
  'mistral-vibe': mistralVibeUrl,
  'qwen-code': qwenCodeUrl,
  rovo: rovoUrl,
  hermes: hermesUrl,
  devin: devinUrl,
  muse: museUrl,
  dsh: dshUrl,
  reasonix: reasonixUrl,
  zcode: zcodeUrl,
  openclaw: openclawUrl,
  jcode: jcodeUrl,
  codebuddy: codebuddyUrl,
  doubao: doubaoUrl,
  atomcode: atomcodeUrl
}
