import { describe, expect, it } from 'vitest'
import { crashMessageLine, crashRouteLabel, WITHHELD_MESSAGE } from './crash-message-line'
import { normalizeCrashStack } from './crash-stack-frames'
import { formatMobileCrashReportText, metricKitDetails } from './mobile-crash-report'
import { createMobileCrashStore } from './mobile-crash-store'

// A fixed clock: the store stamps reports and judges how fresh a hold is.
const NOW = Date.parse('2026-12-01T10:00:00Z')

function memoryStore(platform: 'android' | 'ios' = 'android') {
  let text: string | null = null
  let id = 0
  return createMobileCrashStore({
    file: { read: () => text, write: (next) => (text = next) },
    environment: () => ({
      appVersion: '0.0.40',
      appBuild: '212',
      platform,
      osRelease: platform === 'ios' ? '18.3' : '35',
      device: platform === 'ios' ? 'iPhone' : 'Pixel 8'
    }),
    newId: () => `report-${++id}`,
    now: () => new Date(NOW)
  })
}

describe('mobile crash reports', () => {
  it('keeps diagnostic OS metadata separate when a later launch saves a crash', () => {
    const store = memoryStore('ios')
    const entry = {
      crashOS: 'iPhone OS 18.2 (22C152)',
      crashArchitecture: 'arm64e',
      stackSelection: 'fallback'
    }
    store.record({
      source: 'mobile-native',
      processType: 'ios',
      reason: 'native-crash',
      details: metricKitDetails(entry)
    })
    const [saved] = store.pending()
    expect(saved.osRelease).toBe('18.3')
    expect(saved.details).toEqual({
      crash_os: 'iPhone OS 18.2 (22C152)',
      crash_architecture: 'arm64e',
      stack_selection: 'fallback'
    })
  })

  it('omits absent or malformed diagnostic metadata without rejecting legacy entries', () => {
    const store = memoryStore('ios')
    const legacy = { stack: 'legacy' }
    store.record({
      source: 'mobile-native',
      processType: 'ios',
      reason: 'native-crash',
      details: { native_stack: legacy.stack, ...metricKitDetails(legacy) }
    })
    expect(store.pending()[0].details).toEqual({ native_stack: 'legacy' })
    expect(
      metricKitDetails({ crashOS: 'private text', crashArchitecture: {}, stackSelection: 'other' })
    ).toEqual({})
  })

  it('keeps only frames, by script name, from Hermes, V8 and WebKit stacks', () => {
    const stack = [
      "TypeError: undefined is not an object (evaluating 't.length')",
      // Message lines can end like a location; they are not frames.
      'user typed: deploy the acme-payments repo at 12:30:45',
      '    at eval (eval at run (https://secret-host.ts.net/x.js:1:2), <anonymous>:3:4)',
      '    at anonymous (address at index.android.bundle:1:1492718)',
      '    at Rv (https://orca-page.local/h/secret-host/9f3c2d.js?token=abc:1:8812)',
      'render@orca-page://bundle/Users/kelvin/9f3c2d.js:1:99',
      '    at boot (https://synthetic-laptop.ts.net:1:2)',
      '    at apply (native)'
    ].join('\n')

    expect(normalizeCrashStack(stack)).toBe(
      [
        'at anonymous (index.android.bundle:1:1492718)',
        'at Rv (9f3c2d.js:1:8812)',
        'at render (9f3c2d.js:1:99)',
        'at boot (unknown:1:2)'
      ].join('\n')
    )
  })

  it('withholds a message that might name a computer and leaves other messages alone', () => {
    for (const withheld of [
      // Connection failures, as Android, Node, iOS and OpenSSH word them.
      'Unable to resolve host "foo.ts.net": No address associated with hostname',
      'failed to connect to kelvins-mbp/100.64.1.2 (port 6768) after 10000ms',
      'ssh: Could not resolve hostname devbox: Name or service not known',
      'kelvin@devbox: Permission denied (publickey).',
      'Connection to wss://devbox/rpc timed out',
      'Could not connect to "Kelvin’s MacBook Pro"',
      'getaddrinfo ENOTFOUND kelvins-mbp',
      "Warning: Permanently added 'devbox' (ED25519) to the list of known hosts.",
      'You might be connecting to a server that is pretending to be “devbox” which could put your data at risk.',
      'Hostname kelvins-mbp not verified',
      "The authenticity of host 'devbox (192.168.1.20)' can't be established.",
      'Timeout, server devbox not responding.',
      "kelvin@devbox's password:",
      'dial tcp: lookup devbox: no such host',
      // Anything shaped like a network location, wherever an engine puts it.
      'Invalid URL: Kelvins-MacBook-Pro.local:6768',
      'request to devbox:6768 failed',
      'Failed to fetch ws://box.example.com:6768/rpc',
      'paired with [fe80::1c2a:3bff:fe4d:5e6f%en0]:6768',
      'bad config {"host":"Kelvins MacBook Pro","port":1}',
      'SSH target not found: kelvin@devbox',
      `"ws://devbox:6768/rpc" is not a constructor (evaluating 'new e.h()')`,
      `e.h is not a function. (In 'e.h()', 'e.h' is "host 'kelvins-mbp.local' is unreachable")`,
      `Unexpected token 'd', "devbox:6768 refused" is not valid JSON`,
      "Cannot create property 'label' on string 'kelvin@3dprinter'",
      "Cannot use 'in' operator to search for 'id' in kelvins-mbp.local.",
      'Invalid time zone specified: dev.example.com/',
      'Cannot convert dev.example.com/ to a BigInt',
      'Invalid time zone specified: my_box.home/rpc',
      'string "_gateway:6768" is not a function',
      '此憑證無效，你可能正連接到冒用「devbox」的伺服器。',
      'SSH target not found: 20231234@gpu-server',
      '이 인증서가 유효하지 않습니다. ‘devbox’인 것처럼 위장한 서버에 연결되었을 수 있습니다.',
      'Vous vous connectez peut-être à un serveur prétendant être « devbox », ce qui peut présenter un risque.'
    ]) {
      expect(crashMessageLine(withheld)).toBe(WITHHELD_MESSAGE)
    }
    // Android reports the exception's class apart from its message.
    expect(crashMessageLine('devbox', 'java.net.UnknownHostException')).toBe(WITHHELD_MESSAGE)

    // React's link stays, without the arguments it carries.
    expect(
      crashMessageLine(
        'Minified React error #31; visit https://react.dev/errors/31?args[]=kelvin%40devbox for the full message'
      )
    ).toBe('Minified React error #31; visit https://react.dev/errors/31 for the full message')
    expect(
      crashMessageLine("see https://react.dev/errors/31?args[]=%7Ba(1)%2Frepo'x%7D&args[]=b")
    ).toBe('see https://react.dev/errors/31')

    for (const kept of [
      "undefined is not an object (evaluating 't.length')",
      "Cannot read properties of undefined (reading 'length')",
      'java.lang.IllegalStateException: needs 1.4.297: Orca crash test: native',
      'this.props.items: expected an array',
      "Property 'hostId' doesn't exist",
      'host.split is not a function',
      "Cannot read properties of undefined (reading 'hostName')",
      'Exception in HostFunction: java.lang.IllegalStateException: View is not attached',
      'state.local.items is not iterable',
      "e.foo is not a function. (In 'e.foo(e.width/2)', 'e.foo' is undefined)",
      'Cannot resolve a promise with itself',
      'shared host not connected',
      'Unexpected server response: 502',
      'Bot link lookup cancelled'
    ]) {
      expect(crashMessageLine(kept)).toBe(kept)
    }
  })

  it('redacts paths and tokens and asks about one crash once per build', () => {
    const store = memoryStore()
    const page = {
      source: 'mobile-page' as const,
      processType: 'webview-page',
      reason: 'page-fault' as const,
      desktopVersion: '1.4.297',
      pageBuildId: 'build-a',
      details: {
        error_name: 'TypeError',
        error_message:
          'cannot read /Users/kelvin/work/repo/file.ts with token=ghp_abcdefghijklmnopqrstuvwx',
        error_stack: 'at Rv (9f3c2d.js:1:8812)',
        route: crashRouteLabel('/h/[hostId]/session/[worktreeId]')
      }
    }

    const first = store.record(page)
    expect(first).not.toBeNull()
    const text = formatMobileCrashReportText(first!)
    expect(text).not.toContain('kelvin')
    expect(text).not.toContain('ghp_')
    expect(text).toContain('Desktop version: 1.4.297')
    expect(text).toContain('Page build: build-a')
    expect(text).toContain('at Rv (9f3c2d.js:1:8812)')
    expect(text).toContain('route: h > [hostId] > session > [worktreeId]')

    expect(store.record(page)).toBeNull()
    store.dismiss(first!.id)
    expect(store.record(page)).toBeNull()
    expect(store.pending()).toEqual([])
    // A fault saved on hold is not asked about until the page is known not to recover.
    const held = store.record({ ...page, pageBuildId: 'build-held' }, { hold: true })
    const offered: string[] = []
    store.subscribe((report) => offered.push(report.id))
    expect(store.pending()).toEqual([])
    store.settleHeld(true)
    expect(offered).toEqual([held!.id])
    expect(store.pending().map((report) => report.id)).toEqual([held!.id])
    store.dismiss(held!.id)
    // One the page recovered from is forgotten at the next launch, and counts as new if it returns.
    expect(store.record({ ...page, pageBuildId: 'build-recovered' }, { hold: true })).not.toBeNull()
    store.settleHeld(false)
    expect(offered).toHaveLength(1)
    expect(store.pending()).toEqual([])
    expect(store.record({ ...page, pageBuildId: 'build-recovered' }, { hold: true })).not.toBeNull()
    store.settleHeld(false)
    // A native crash is read by a later launch, maybe of a newer build: it keeps the build that crashed.
    const native = store.record({
      source: 'mobile-native',
      processType: 'android',
      reason: 'native-crash',
      crashedBuild: { appVersion: '0.0.39', appBuild: '211' },
      details: { error_name: 'signal 11' }
    })
    expect(formatMobileCrashReportText(native!)).toContain('App version: 0.0.39 (211)')
    store.dismiss(native!.id)
    // The same crash from a page the desktop rebuilt is a new one.
    expect(store.record({ ...page, pageBuildId: 'build-b' })).not.toBeNull()
  })

  it('offers only the held fault that failed, not one its page recovered from', () => {
    let clock = Date.parse('2026-12-19T12:00:00Z')
    let text: string | null = null
    let id = 0
    const store = createMobileCrashStore({
      file: { read: () => text, write: (next) => (text = next) },
      environment: () => ({
        appVersion: '0.0.40',
        appBuild: '212',
        platform: 'android',
        osRelease: '35',
        device: 'Pixel 8'
      }),
      newId: () => `report-${++id}`,
      now: () => new Date(clock)
    })
    const fault = (message: string, route = 'tasks') => ({
      source: 'mobile-page' as const,
      processType: 'webview',
      reason: 'page-fault' as const,
      pageBuildId: 'build-a',
      desktopVersion: '1.4.297',
      details: {
        error_name: 'TypeError',
        error_message: message,
        error_stack: 'at Rv (a.js:1:2)',
        route
      }
    })
    const failing = store.record(fault('failing'), { hold: true })
    clock += 30_000
    store.record(fault('recovered'), { hold: true })
    // The failing fault's repeat on the reload wins even in the same millisecond as another,
    // and the offer describes that latest occurrence.
    expect(store.record(fault('failing', 'session'), { hold: true })).toBeNull()
    store.settleHeld(true)
    expect(store.pending().map((report) => report.id)).toEqual([failing!.id])
    expect(store.pending()[0]!.details.route).toBe('session')
    store.dismiss(failing!.id)

    // A fault already asked about failing again offers nothing, not a recovered hold.
    store.record(fault('recovered-2'), { hold: true })
    expect(store.record(fault('failing'), { hold: true })).toBeNull()
    store.settleHeld(true)
    expect(store.pending()).toEqual([])
    // The recovered one is forgotten, so it is new if it returns.
    expect(store.record(fault('recovered'), { hold: true })).not.toBeNull()

    // A hold pushed out by newer reports was never offered, so its fault counts as new.
    for (const n of [1, 2, 3, 4, 5]) {
      store.record(fault(`other ${n}`))
    }
    expect(store.record(fault('recovered'), { hold: true })).not.toBeNull()

    // A hold gives way before an unsent report, even as the newest.
    const unsent = store.pending().map((report) => report.id)
    expect(unsent).toHaveLength(5)
    store.record(fault('one more hold'), { hold: true })
    expect(store.pending().map((report) => report.id)).toEqual(unsent)
  })

  it('keeps a fatal crash for the next launch', () => {
    const store = memoryStore()
    // A listener is told only of crashes the app survives; the process is dying here.
    store.subscribe((report) => store.dismiss(report.id))
    const fatalInput = {
      source: 'mobile-app' as const,
      processType: 'hermes',
      reason: 'fatal-js-error' as const,
      details: { error_name: 'Error', error_message: 'boom', error_stack: 'at a (b.js:1:2)' }
    }
    const fatal = store.record(fatalInput)
    expect(store.pending().map((report) => report.id)).toEqual([fatal!.id])

    store.markSent(fatal!.id)
    store.dismiss(fatal!.id)
    expect(store.pending()).toEqual([])

    // iOS reports each fatal's own abort as a native crash in a later period, repeats included: once each.
    expect(store.record({ ...fatalInput })).toBeNull()
    // The window the caller draws around the native record must hold the error's own time.
    const window = { from: NOW - 60_000, to: NOW + 5_000 }
    expect(store.takeNativeEcho({ from: NOW - 3_600_000, to: NOW - 1_800_000 })).toBe(false)
    // A native record from another build is another crash.
    expect(store.takeNativeEcho({ ...window, build: '0.0.39 211' })).toBe(false)
    expect(store.takeNativeEcho({ ...window, build: '0.0.40 212' })).toBe(true)
    expect(store.takeNativeEcho({ ...window, build: '212' })).toBe(true)
    expect(store.takeNativeEcho(window)).toBe(false)
  })
})
