import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { EmulatorError } from '../emulator-errors'
import type { EmulatorGesturePoint } from '../emulator-gesture-sender'
import { isDeviceHubInputActive } from '../simulator-device-hub-input'
import {
  parseXcodeScreenSize,
  xcodeButtonCommand,
  xcodeGestureCommand,
  xcodeRotateCommand,
  xcodeTapCommand,
  xcodeTypeCommand,
  type XcodeScreenSize
} from './xcode-interaction-commands'

// Drives a simulator through Xcode 27's own input path (`xcrun mcpbridge` DeviceInteraction tools),
// the one Device Hub leaves open after it shadows serve-sim's HID input.

export type XcodeDeviceCapture = {
  screenshotPath: string
  hierarchyPath: string
  screen: XcodeScreenSize | null
}

export type XcodeDeviceInput =
  | { kind: 'tap'; x: number; y: number }
  | { kind: 'gesture'; points: EmulatorGesturePoint[] }
  | { kind: 'type'; text: string }
  | { kind: 'button'; name: string }
  | { kind: 'rotate'; orientation: string }

type DeviceSession = { key: string; screen: XcodeScreenSize | null }

const NOT_APPROVED_RE = /isn't approved to use Xcode's tools/i
const APPROVAL_PENDING_RE = /waiting for the user to approve/i
// Long enough for Xcode to record the request, short enough to answer before the CLI's runtime timeout.
const APPROVAL_REQUEST_TIMEOUT_MS = 15_000
const TOOL_TIMEOUT_MS = 120_000
const SESSION_GONE_RE = /Session not found/i
const ORCA_SESSION_PREFIX = 'Orca '
const DEVICE_IN_USE_RE = /already in use by a different session with key '([^']+)'/

export class XcodeDeviceInteraction {
  private client: Promise<Client> | null = null
  private readonly sessions = new Map<string, Promise<DeviceSession>>()

  /** Sends the input through Xcode when Device Hub shadows serve-sim; false means serve-sim should send it. */
  async sendIfDeviceHubActive(udid: string, input: XcodeDeviceInput): Promise<boolean> {
    if (!(await isDeviceHubInputActive(udid))) {
      return false
    }
    await this.synthesize(udid, await this.command(udid, input))
    return true
  }

  private async command(udid: string, input: XcodeDeviceInput): Promise<string> {
    switch (input.kind) {
      case 'tap':
        return xcodeTapCommand(input.x, input.y, await this.screenSize(udid))
      case 'gesture':
        return xcodeGestureCommand(input.points, await this.screenSize(udid))
      case 'type':
        return xcodeTypeCommand(input.text)
      case 'button':
        return xcodeButtonCommand(input.name)
      case 'rotate':
        // The next capture reports the turned screen, so drop the stale size first.
        this.invalidateScreenSize(udid)
        return xcodeRotateCommand(input.orientation)
    }
  }

  /** Runs one interaction command (or none, to only capture) and returns the resulting device state. */
  async synthesize(udid: string, command?: string): Promise<XcodeDeviceCapture> {
    let session = await this.session(udid)
    const run = (key: string): Promise<Record<string, unknown>> =>
      this.callTool('DeviceInteractionSynthesize', {
        interactSessionKey: key,
        ...(command ? { interactionCommand: command } : {})
      })
    let result: Record<string, unknown>
    try {
      result = await run(session.key)
    } catch (error) {
      // Xcode closes an idle interaction session on its own; open a fresh one once.
      if (!SESSION_GONE_RE.test(error instanceof Error ? error.message : '')) {
        throw error
      }
      this.sessions.delete(udid)
      session = await this.session(udid)
      result = await run(session.key)
    }
    const screenshotPath = stringField(result, 'screenshotPath')
    const hierarchyPath = stringField(result, 'hierarchyPath')
    const hierarchy = await readFile(hierarchyPath, 'utf8').catch(() => '')
    session.screen = parseXcodeScreenSize(hierarchy) ?? session.screen
    return { screenshotPath, hierarchyPath, screen: session.screen }
  }

  /** Screen size in points, captured once per session and refreshed by every later interaction. */
  async screenSize(udid: string): Promise<XcodeScreenSize> {
    const session = await this.session(udid)
    const screen = session.screen ?? (await this.synthesize(udid)).screen
    if (!screen) {
      throw new EmulatorError('emulator_error', 'Xcode did not report the simulator screen size.')
    }
    return screen
  }

  invalidateScreenSize(udid: string): void {
    void this.sessions
      .get(udid)
      ?.then((session) => {
        session.screen = null
      })
      .catch(() => {})
  }

  async endSession(udid: string): Promise<void> {
    const pending = this.sessions.get(udid)
    if (!pending) {
      return
    }
    this.sessions.delete(udid)
    // Xcode warns an open interaction session is expensive and affects its UI, so always close it.
    const session = await pending.catch(() => null)
    if (session) {
      await this.callTool('DeviceInteractionEndSession', {
        interactionSessionKey: session.key
      }).catch(() => {})
    }
  }

  private session(udid: string): Promise<DeviceSession> {
    let pending = this.sessions.get(udid)
    if (!pending) {
      pending = this.startSession(udid)
      this.sessions.set(udid, pending)
      pending.catch(() => this.sessions.delete(udid))
    }
    return pending
  }

  private async startSession(udid: string): Promise<DeviceSession> {
    const start = (): Promise<Record<string, unknown>> =>
      this.callTool('DeviceInteractionStartSession', {
        deviceIdentifier: udid,
        // Xcode refuses an identifier that was used recently, even after its session ended.
        sessionIdentifier: `${ORCA_SESSION_PREFIX}${udid.slice(0, 8)} ${Date.now().toString(36)}`
      })
    let result: Record<string, unknown>
    try {
      result = await start()
    } catch (error) {
      // Xcode keeps a session after its client dies; reclaim one an earlier Orca process left behind.
      const staleKey = DEVICE_IN_USE_RE.exec(error instanceof Error ? error.message : '')?.[1]
      if (!staleKey?.startsWith(ORCA_SESSION_PREFIX)) {
        throw error
      }
      await this.callTool('DeviceInteractionEndSession', { interactionSessionKey: staleKey })
      result = await start()
    }
    return { key: stringField(result, 'interactionSessionKey'), screen: null }
  }

  private async callTool(
    name: string,
    args: Record<string, unknown>,
    retriedAfterApproval = false
  ): Promise<Record<string, unknown>> {
    const client = await this.connect()
    const response = await client.callTool({ name, arguments: args }, undefined, {
      timeout: TOOL_TIMEOUT_MS
    })
    const text = (Array.isArray(response.content) ? response.content : [])
      .map((part) => (part?.type === 'text' ? String(part.text) : ''))
      .join('\n')
    if (response.isError) {
      if (!retriedAfterApproval && NOT_APPROVED_RE.test(text)) {
        await this.requestApproval(client)
        return this.callTool(name, args, true)
      }
      if (APPROVAL_PENDING_RE.test(text)) {
        throw new EmulatorError(
          'emulator_input_blocked',
          "Xcode's Device Hub is open, and Xcode needs you to allow Orca to drive the simulator. Approve Orca from the Xcode MCP icon in the menu bar, then try again."
        )
      }
      throw new EmulatorError('emulator_error', `Xcode ${name} failed: ${text}`)
    }
    if (isRecord(response.structuredContent)) {
      return response.structuredContent
    }
    try {
      const parsed: unknown = JSON.parse(text)
      return isRecord(parsed) ? parsed : { message: text }
    } catch {
      return { message: text }
    }
  }

  // Opening a workspace is what makes Xcode ask the user to approve this agent; an empty one is enough.
  private async requestApproval(client: Client): Promise<void> {
    const workspace = join(tmpdir(), 'orca-xcode-device-hub', 'Orca.xcworkspace')
    await mkdir(workspace, { recursive: true })
    await writeFile(
      join(workspace, 'contents.xcworkspacedata'),
      '<?xml version="1.0" encoding="UTF-8"?>\n<Workspace version = "1.0">\n</Workspace>\n'
    )
    // The empty workspace never resolves a run destination, so the open call errors after approval; that is fine.
    await client
      .callTool({ name: 'XcodeOpenWorkspace', arguments: { path: workspace } }, undefined, {
        timeout: APPROVAL_REQUEST_TIMEOUT_MS
      })
      .catch(() => {})
  }

  private connect(): Promise<Client> {
    this.client ??= openMcpBridge().catch((error: unknown) => {
      this.client = null
      throw new EmulatorError(
        'emulator_simctl_unavailable',
        `Xcode 27 or later is needed to drive a simulator while Device Hub is open (xcrun mcpbridge failed: ${error instanceof Error ? error.message : String(error)}).`
      )
    })
    return this.client
  }
}

async function openMcpBridge(): Promise<Client> {
  const [{ Client }, { StdioClientTransport }] = await Promise.all([
    import('@modelcontextprotocol/sdk/client/index.js'),
    import('@modelcontextprotocol/sdk/client/stdio.js')
  ])
  const transport = new StdioClientTransport({
    command: 'xcrun',
    args: ['mcpbridge'],
    stderr: 'ignore'
  })
  const client = new Client({ name: 'orca', version: '1.0.0' })
  await client.connect(transport)
  return client
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringField(result: Record<string, unknown>, field: string): string {
  const value = result[field]
  if (typeof value !== 'string' || value.length === 0) {
    throw new EmulatorError('emulator_error', `Xcode response is missing ${field}.`)
  }
  return value
}
