const assert = require('node:assert/strict')
const { test } = require('node:test')
const { runInNewContext } = require('node:vm')
const zlib = require('node:zlib')
const { loadArkts, util } = require('./arkts-source.cjs')
const shellRoutes = loadArkts(
  'navigation/ShellRoute.ets',
  ['desktopPath', 'shellRouterParams', 'readShellRoute', 'sessionOpenParam'],
  { bundleCompat: require('../../entry/src/main/ets/vendor/bundle-compat.js') }
)
const { createRpcPeer } = require('./fixtures/rpc-peer.cjs')

const bytes = loadArkts(
  'transport/crypto/Bytes.ets',
  ['base64Encode', 'base64Decode', 'utf8Encode', 'utf8Decode'],
  { util }
)
const hostId = 'a'.repeat(32)
const meta = { id: hostId, name: 'Test host', endpoint: 'ws://test', publicKeyB64: 'key' }
const manifest = {
  buildId: 'build',
  routes: [
    {
      pathname: '/h/[hostId]',
      canOwnHostArea: true,
      canOwnHostAreaAcrossLayouts: true,
      grants: ['storage', 'navigate'],
      optionalGrants: []
    }
  ]
}
const connect = (client) => client.connect('ws://test', 'synthetic-token', 'key', 'v2')
const post = (bridge, frame) => bridge.onClientMessage(JSON.stringify({ v: 1, ...frame }))
function createController() {
  const replies = []
  return {
    replies,
    runJavaScript(script) {
      replies.push(JSON.parse(JSON.parse(script.slice('window.__orcaNativePush('.length, -1))))
      return Promise.resolve()
    }
  }
}

test('a measured cutout and single crossing hinge reach the page and clear when the window moves', () => {
  const { projectPageRegions } = loadArkts('webshell/WindowRegions.ets', ['projectPageRegions'])
  const peer = createRpcPeer()
  const { BridgeHost } = loadArkts('webshell/BridgeHost.ets', ['BridgeHost'], { ...peer, ...bytes })
  const controller = createController()
  const bridge = new BridgeHost(
    new peer.SpikeRpcClient(),
    controller,
    manifest,
    meta,
    `/h/${hostId}`
  )
  const regions = {
    occlusions: [{ x: 25, y: 4, width: 40, height: 28 }],
    creases: [{ x: 322, y: 0, width: 18, height: 640 }]
  }
  const send = (frame) => {
    const page = projectPageRegions(regions, frame)
    bridge.setPageGeometry({ occlusions: page.occlusions, sideRail: false }, page.division)
  }
  send({ x: 40, y: 20, width: 560, height: 580 })
  bridge.onPushChannelReady()
  post(bridge, { type: 'ready' })
  assert.deepEqual(controller.replies.at(-1).pageGeometry.occlusions, [
    { x: 0, y: 0, width: 25, height: 12 }
  ])
  assert.deepEqual(controller.replies.at(-1).foldDivision, {
    axis: 'vertical',
    start: 282,
    end: 300
  })
  send({ x: 345, y: 20, width: 255, height: 580 })
  assert.deepEqual(controller.replies.at(-1).pageGeometry.occlusions, [])
  assert.equal(controller.replies.at(-1).foldDivision, null)
  bridge.dispose()
})

test('a terminal rail press is scoped to its visible page, active input owner and connected transport', async () => {
  const contract = loadArkts('webshell/TerminalRailClaim.ets', [
    'parseTerminalRailClaim',
    'terminalRailKeyEnabled',
    'terminalRailKeys',
    'TERMINAL_RAIL_ARROWS'
  ])
  const peer = createRpcPeer()
  const { BridgeHost } = loadArkts('webshell/BridgeHost.ets', ['BridgeHost'], {
    ...peer,
    ...bytes,
    ...contract
  })
  const controller = createController()
  const host = `/h/${hostId}`
  const terminal = `${host}/session/worktree-a`
  const railManifest = {
    ...manifest,
    routes: [
      ...manifest.routes,
      {
        pathname: '/h/[hostId]/session/[worktreeId]',
        grants: ['navigate'],
        optionalGrants: ['terminalKeyRail']
      }
    ]
  }
  const bridge = new BridgeHost(new peer.SpikeRpcClient(), controller, railManifest, meta, host)
  const claims = []
  bridge.setTerminalRailClaimSink((claim) => claims.push(claim))
  bridge.setTerminalRailFocus(true)
  bridge.onPushChannelReady()
  post(bridge, { type: 'ready' })
  const toolbar = {
    canSend: true,
    canCompose: false,
    keyboardVisible: false,
    liveInputEnabled: true,
    phoneDisplayMode: true,
    runsAgent: false,
    modifiers: { ctrl: 'off', alt: 'off', shift: 'off' }
  }
  const claim = (owner) =>
    post(bridge, {
      type: 'notify',
      name: 'terminal-key-rail-claim',
      claimed: true,
      inputOwner: owner,
      toolbar
    })
  claim('pane-a')
  assert.equal(await bridge.sendTerminalRailKey('pane-a', 'arrowUp'), false)
  post(bridge, { type: 'notify', name: 'location', href: terminal })
  assert.equal(claims.at(-1)?.owner, 'pane-a')
  bridge.setPageGeometry({ occlusions: [], sideRail: true }, null, ['arrowUp', 'moreKeys'])
  assert.equal(await bridge.sendTerminalRailKey('pane-a', 'arrowUp'), true)
  assert.deepEqual(controller.replies.at(-1), {
    v: 1,
    type: 'terminalKey',
    inputOwner: 'pane-a',
    key: 'arrowUp'
  })
  claim('pane-b')
  assert.equal(await bridge.sendTerminalRailKey('pane-a', 'arrowUp'), false)
  assert.equal(await bridge.sendTerminalRailKey('pane-b', 'enter'), false)
  bridge.setTerminalRailFocus(false)
  assert.equal(await bridge.sendTerminalRailKey('pane-b', 'arrowUp'), false)
  bridge.setTerminalRailFocus(true)
  bridge.suspendTransport(1)
  assert.equal(claims.at(-1), null)
  assert.equal(await bridge.sendTerminalRailKey('pane-b', 'arrowUp'), false)
  bridge.attachTransport(new peer.SpikeRpcClient(), 'lan')
  assert.equal(await bridge.sendTerminalRailKey('pane-b', 'arrowUp'), false)
  claim('pane-b')
  assert.equal(await bridge.sendTerminalRailKey('pane-b', 'arrowUp'), true)
  post(bridge, { type: 'notify', name: 'location', href: host })
  assert.equal(claims.at(-1), null)
  assert.equal(await bridge.sendTerminalRailKey('pane-b', 'arrowUp'), false)
  bridge.dispose()
})

test('a drawable side strip clips above the keyboard and disappears when outside the window', () => {
  const terminalRail = require('../../entry/src/main/ets/vendor/terminal-rail.js')
  const { projectSideRail } = loadArkts('webshell/WindowRegions.ets', ['projectSideRail'], {
    terminalRail
  })
  const regions = {
    occlusions: [],
    creases: [],
    rail: { side: 'right', region: { x: 316, y: 64, width: 84, height: 600 } }
  }
  const frame = { x: 0, y: 32, width: 400, height: 660 }
  const clipped = projectSideRail(regions, frame, 400)
  assert.equal(clipped.height, 336)
  assert.equal(clipped.bottom, 292)
  assert.equal(projectSideRail(regions, frame, 60), null)
  assert.equal(projectSideRail(regions, { ...frame, width: 316 }), null)
})

test('a system status column can reserve a side strip while a camera cutout alone cannot', async () => {
  const terminalRail = require('../../entry/src/main/ets/vendor/terminal-rail.js')
  const empty = { left: 0, top: 0, width: 0, height: 0 }
  const avoid = { leftRect: empty, rightRect: empty, topRect: empty, bottomRect: empty }
  const cutout = { left: 948, top: 198, width: 252, height: 141 }
  let status = { ...avoid, topRect: { left: 948, top: 0, width: 252, height: 174 } }
  let observed
  const { ShellWindowRegions } = loadArkts('webshell/WindowRegions.ets', ['ShellWindowRegions'], {
    terminalRail,
    window: { AvoidAreaType: { TYPE_SYSTEM: 0, TYPE_KEYBOARD: 3, TYPE_NAVIGATION_INDICATOR: 4 } },
    display: {
      on() {},
      off() {},
      isFoldable: () => false,
      convertGlobalToRelativeCoordinate: () => ({ displayId: 0, position: { x: 0, y: 0 } }),
      getDisplayByIdSync: () => ({ getCutoutInfo: async () => ({ boundingRects: [cutout] }) })
    },
    AppStorage: { setOrCreate: (_key, value) => observed?.(JSON.parse(value || 'null')) }
  })
  const regions = new ShellWindowRegions({
    on() {},
    off() {},
    getWindowProperties: () => ({ windowRect: { ...empty, width: 1200, height: 2400 } }),
    getUIContext: () => ({ px2vp: (pixels) => pixels / 3 }),
    getWindowAvoidArea: (type) => (type === 0 ? status : avoid)
  })
  let next = new Promise((resolve) => {
    observed = resolve
  })
  regions.start()
  let state = await next
  assert.equal(state.rail.side, 'right')
  assert.equal(state.rail.region.width, 84)
  assert.equal(state.rail.region.y, 113)
  status = { ...avoid, topRect: { left: 0, top: 0, width: 1200, height: 60 } }
  next = new Promise((resolve) => {
    observed = resolve
  })
  regions.refresh()
  state = await next
  assert.equal(state.rail, null)
  regions.dispose()
})

test('closing during handshake rejects the connection', async () => {
  const peer = createRpcPeer({ authenticate: false })
  const client = new peer.SpikeRpcClient()
  const pending = assert.rejects(connect(client), /socket closed/)
  peer.close()
  await pending
})

test('a silent handshake ends at its deadline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const peer = createRpcPeer({ authenticate: false })
  const client = new peer.SpikeRpcClient()
  const pending = assert.rejects(connect(client), /连接超时/)
  t.mock.timers.tick(10000)
  await pending
})

test('an unanswered RPC returns a delivery-unknown timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const peer = createRpcPeer()
  const client = new peer.SpikeRpcClient()
  await connect(client)
  const pending = client.request('worktree.create', '{"name":"test"}')
  t.mock.timers.tick(15000)
  const response = await pending
  assert.equal(response.errorCode, 'timeout')
  assert.match(response.errorMessage, /delivery may have occurred/)
  client.close()
})

test('an asynchronous transport send failure ends the request', async () => {
  const peer = createRpcPeer()
  const client = new peer.SpikeRpcClient()
  await connect(client)
  peer.failSend()
  assert.equal((await client.request('status.get', null)).errorCode, 'closed')
})

test('compressed binary reaches the public frame listener as plaintext', async () => {
  const peer = createRpcPeer()
  const client = new peer.SpikeRpcClient()
  client.setFflate(require('../../entry/src/main/ets/vendor/fflate-umd.js'))
  await connect(client)
  const payload = Buffer.from('terminal output')
  const wrapper = Buffer.alloc(6)
  wrapper.set([0x7a, 2])
  wrapper.writeUInt32LE(15, 2)
  const received = new Promise((resolve) => client.onBinaryFrames(resolve))
  peer.receiveBinary(Buffer.concat([wrapper, zlib.gzipSync(payload)]))
  assert.deepEqual(Buffer.from(await received), Buffer.from('terminal output'))
  client.close()
})

test('bridge request and subscription preserve execution-host routing and protect credentials', async () => {
  const peer = createRpcPeer()
  const client = new peer.SpikeRpcClient()
  await connect(client)
  const { BridgeHost } = loadArkts('webshell/BridgeHost.ets', ['BridgeHost'], { ...peer, ...bytes })
  const bridge = new BridgeHost(client, createController(), manifest, meta, `/h/${hostId}`)
  post(bridge, {
    type: 'request',
    id: 'request',
    method: 'worktree.ps',
    envelope: { executionHost: 'runtime:vm', deviceToken: 'forged' }
  })
  post(bridge, {
    type: 'subscribe',
    id: 'subscription',
    method: 'session.tabs.subscribeAll',
    envelope: { executionHost: 'runtime:vm', id: 'forged' }
  })
  await new Promise(setImmediate)
  const [request, subscription] = peer.sent.map(JSON.parse)
  assert.equal(request.executionHost, 'runtime:vm')
  assert.equal(request.deviceToken, 'synthetic-token')
  assert.equal(subscription.executionHost, 'runtime:vm')
  bridge.dispose()
  client.close()
})

test('a draft written through the bridge survives reopening', () => {
  const stores = new Map()
  const preferences = {
    getPreferencesSync: (_context, { name }) => {
      if (!stores.has(name)) {
        stores.set(name, new Map())
      }
      const values = stores.get(name)
      return {
        getSync: (key, fallback) => values.get(key) ?? fallback,
        putSync: (key, value) => values.set(key, value),
        hasSync: (key) => values.has(key),
        deleteSync: (key) => values.delete(key),
        flushSync() {}
      }
    }
  }
  const settings = loadArkts(
    'settings/SettingsStore.ets',
    ['PAGE_PREFERENCE_KEYS', 'readPagePreferencesSync', 'writePagePreferenceSync'],
    { preferences }
  )
  const { PageStorageStore } = loadArkts('storage/PageStorageStore.ets', ['PageStorageStore'], {
    preferences,
    ...settings
  })
  const peer = createRpcPeer()
  const { BridgeHost } = loadArkts('webshell/BridgeHost.ets', ['BridgeHost'], { ...peer, ...bytes })
  const client = { onBinaryFrames() {}, cancelById() {} }
  const key = `orca:terminalDrafts:${hostId}:tree:tab`
  const first = new BridgeHost(client, createController(), manifest, meta, `/h/${hostId}`)
  first.setStorage(new PageStorageStore({}, hostId))
  post(first, { type: 'notify', name: 'storage', key, value: 'unsent draft' })
  first.dispose()
  const controller = createController()
  const second = new BridgeHost(client, controller, manifest, meta, `/h/${hostId}`)
  second.setStorage(new PageStorageStore({}, hostId))
  second.onPushChannelReady()
  post(second, { type: 'request', id: 'read', method: 'native.storage.read', params: { key } })
  assert.equal(controller.replies[0].payload.result.value, 'unsent draft')
  second.dispose()
})

test('manifest traversal is rejected before a bundle can be installed', async () => {
  const { WebBundleFetcher } = loadArkts('transport/WebBundleFetcher.ets', ['WebBundleFetcher'])
  const fetcher = new WebBundleFetcher({}, { filesDir: '/unused' })
  await assert.rejects(
    fetcher.ensureBundle({
      buildId: 'safe',
      entrypoint: 'index.html',
      chunkBytes: 49152,
      rangeBytes: 0,
      assets: [{ path: '../../outside', byteLength: 1, sha256: 'a'.repeat(64) }]
    }),
    /Invalid bundle asset/
  )
})

test('stopping dictation sends queued PCM and the partial tail before finish', async () => {
  const peer = createRpcPeer()
  let read
  const capturer = {
    on(_event, callback) {
      read = callback
    },
    off() {},
    start: async () => {},
    stop: async () => {},
    release: async () => {}
  }
  const audio = {
    AudioSamplingRate: {},
    AudioChannel: {},
    AudioSampleFormat: {},
    AudioEncodingType: {},
    SourceType: {},
    createAudioCapturer: async () => capturer
  }
  const { DictationController } = loadArkts(
    'dictation/DictationController.ets',
    ['DictationController'],
    {
      ...peer,
      util,
      audio,
      abilityAccessCtrl: {
        createAtManager: () => ({ requestPermissionsFromUser: async () => ({ authResults: [0] }) })
      }
    }
  )
  const chunks = []
  const order = []
  const rpc = {
    request: async (method, params) => {
      order.push(method)
      if (method === 'speech.dictation.chunk') {
        chunks.push(Buffer.from(JSON.parse(params).audioBase64, 'base64'))
      }
      return new peer.RpcSuccess('response', '{}')
    }
  }
  const controller = new DictationController({}, () => {})
  assert.equal(await controller.start('dictation', rpc), true)
  read(new Uint8Array(5000).buffer)
  await controller.stop()
  assert.deepEqual(Buffer.concat(chunks), Buffer.alloc(5000))
  assert.equal(order.at(-1), 'speech.dictation.finish')
})

test('the public microphone stop result contains the ring tail and overflow loss', async () => {
  let read
  const capturer = {
    on(event, callback) {
      if (event === 'readData') {
        read = callback
      }
    },
    off() {},
    start: async () => {},
    stop: async () => {},
    release: async () => {}
  }
  const audio = {
    AudioSamplingRate: {},
    AudioChannel: {},
    AudioSampleFormat: {},
    AudioEncodingType: {},
    SourceType: {},
    createAudioCapturer: async () => capturer
  }
  const nativeModules = {
    ...loadArkts('webshell/NativeSpeech.ets', ['NativeSpeech'], { util }),
    ...loadArkts('webshell/NativeImageActions.ets', ['NativeImageActions'], { util }),
    ...loadArkts('webshell/NativePdfViewer.ets', ['NativePdfViewer'], { util })
  }
  const { NativeDevice } = loadArkts('webshell/NativeDevice.ets', ['NativeDevice'], {
    ...bytes,
    ...nativeModules,
    readDictationEngine: async () => 'computer',
    DICTATION_ENGINE_ONDEVICE: 'phone',
    window: {
      getLastWindow: async () => ({
        setWindowKeepScreenOn: async () => {},
        getWindowProperties: () => ({ isKeepScreenOn: false })
      })
    },
    audio,
    abilityAccessCtrl: {
      createAtManager: () => ({ requestPermissionsFromUser: async () => ({ authResults: [0] }) })
    }
  })
  const device = new NativeDevice({})
  await device.serve('native.audio.start', { sampleRate: 16000 })
  // The oldest 10,000 bytes overflow. They are not the bytes the rest are, so the tail kept can be told
  // from the head dropped.
  const heard = Buffer.alloc(170000, 65)
  heard.fill(66, 10000)
  const tail = Buffer.from(heard.subarray(10000))
  read(heard.buffer)
  const result = await device.serve('native.audio.stop', {})
  assert.equal(result.droppedBytes, 10000)
  assert.deepEqual(Buffer.from(result.base64, 'base64'), tail)
  await device.dispose()
})

test('encoded workspace deep links retain their workspace boundary', () => {
  const { parseLaunchRoute } = loadArkts(
    'navigation/LaunchRoute.ets',
    ['parseLaunchRoute'],
    shellRoutes
  )
  const route = parseLaunchRoute(`orca://session?hostId=${hostId}&worktreeId=tree%2Fone`)
  assert.equal(route.params.route, `/h/${hostId}/session/tree%2Fone`)
  assert.equal(parseLaunchRoute('https://example.com'), null)
})

test('the bridge reports a workspace location without interpreting its encoded ID as a path', () => {
  const peer = createRpcPeer()
  const { BridgeHost } = loadArkts('webshell/BridgeHost.ets', ['BridgeHost'], { ...peer, ...bytes })
  const bridge = new BridgeHost(
    new peer.SpikeRpcClient(),
    createController(),
    {
      ...manifest,
      routes: [
        ...manifest.routes,
        {
          pathname: '/h/[hostId]/session/[worktreeId]',
          canOwnHostArea: true,
          canOwnHostAreaAcrossLayouts: true,
          grants: ['navigate'],
          optionalGrants: []
        }
      ]
    },
    meta,
    `/h/${hostId}`
  )
  const locations = []
  bridge.setLocationSink((pathname, params) =>
    locations.push([pathname, params.executionHost ?? ''])
  )
  bridge.onPushChannelReady()
  post(bridge, { type: 'ready' })
  const windowsPathname = `/h/${hostId}/session/repo%3A%3AC%3A%5CMy%20Project`
  const posixPathname = `/h/${hostId}/session/repo%3A%3A%2FUsers%2Fme%2Fproject`
  post(bridge, {
    type: 'notify',
    name: 'location',
    href: `${windowsPathname}?executionHost=runtime%3Awsl`
  })
  post(bridge, { type: 'notify', name: 'location', href: posixPathname })
  post(bridge, { type: 'notify', name: 'location', href: `/h/${hostId}/unserved/repo%2Ffolder` })
  post(bridge, { type: 'notify', name: 'location', href: `/h/${hostId}/session/%2e%2e` })
  post(bridge, {
    type: 'notify',
    name: 'location',
    href: `/h/${'b'.repeat(32)}/session/repo%2Ffolder`
  })
  assert.deepEqual(locations, [
    [windowsPathname, 'runtime:wsl'],
    [posixPathname, '']
  ])
})

test('the workspace drawer opens the created session when an older page posts Back before navigation', async () => {
  const peer = createRpcPeer()
  const { BridgeHost } = loadArkts('webshell/BridgeHost.ets', ['BridgeHost'], { ...peer, ...bytes })
  const controller = createController()
  const bridge = new BridgeHost(
    new peer.SpikeRpcClient(),
    controller,
    {
      ...manifest,
      routes: [
        ...manifest.routes,
        ...['/h/[hostId]/new-workspace', '/h/[hostId]/session/[worktreeId]'].map((pathname) => ({
          pathname,
          grants: ['navigate'],
          optionalGrants: []
        }))
      ]
    },
    meta,
    `/h/${hostId}/new-workspace`
  )
  const exits = []
  bridge.setNavigation(
    () => exits.push('closed'),
    () => {}
  )
  bridge.setOverlayNavigation((pathname, params) =>
    exits.push([pathname, params.name, params.created, params.executionHost])
  )
  bridge.onPushChannelReady()
  post(bridge, { type: 'ready' })
  assert.deepEqual(controller.replies.find((frame) => frame.type === 'init').pageRoutes, [
    '/h/[hostId]/new-workspace'
  ])
  const target = `/h/${hostId}/session/folder%3A%2Fremote%2FProject`
  const query = '?name=QA+Session+%2B+Tools&created=1&executionHost=runtime%3Assh'
  const { SHELL_PAGE_CHANNEL_SCRIPT } = loadArkts('webshell/ShellPageChannelScript.ets', [
    'SHELL_PAGE_CHANNEL_SCRIPT'
  ])
  const window = {
    orcaNative: {
      isWorkspaceDrawer: () => true,
      postMessage: (frame) => bridge.onClientMessage(frame)
    }
  }
  runInNewContext(SHELL_PAGE_CHANNEL_SCRIPT, { window, queueMicrotask })
  const notify = (frame) =>
    window.orcaBridge.postMessage(JSON.stringify({ v: 1, type: 'notify', ...frame }))
  post(bridge, { type: 'notify', name: 'location', href: target + query })
  post(bridge, { type: 'notify', name: 'navigate', href: `/h/${'b'.repeat(32)}/session/folder` })
  notify({ name: 'navigate-back' })
  await Promise.resolve()
  assert.deepEqual(exits, ['closed'])
  notify({ name: 'navigate-back' })
  notify({ name: 'navigate', href: target + query, replace: true })
  await Promise.resolve()
  assert.deepEqual(exits, ['closed', [target, 'QA Session + Tools', '1', 'runtime:ssh']])
  bridge.dispose()
})

test('an opened session retains the desktop list across a bridge init and consumes its target once', () => {
  const peer = createRpcPeer()
  const { BridgeHost } = loadArkts('webshell/BridgeHost.ets', ['BridgeHost'], { ...peer, ...bytes })
  const host = `/h/${hostId}`
  const session = `${host}/session/folder%3Aone`
  const controller = createController()
  const bridge = new BridgeHost(
    new peer.SpikeRpcClient(),
    controller,
    {
      ...manifest,
      routes: [
        ...manifest.routes,
        { pathname: '/h/[hostId]/session/[worktreeId]', grants: ['navigate'], optionalGrants: [] }
      ]
    },
    meta,
    host
  )
  bridge.setRouteParams({ open: `${session}?paneKey=terminal%3A2` })
  bridge.onPushChannelReady()
  post(bridge, { type: 'ready' })
  assert.equal(controller.replies.at(-1).route.params.open, `${session}?paneKey=terminal%3A2`)
  post(bridge, { type: 'notify', name: 'location', href: session })
  post(bridge, {
    type: 'notify',
    name: 'route-param-clear',
    param: 'open',
    value: `${session}?paneKey=terminal%3A2`
  })
  bridge.setUiLocale('zh')
  assert.equal(controller.replies.at(-1).ownsHostArea, true)
  assert.deepEqual(controller.replies.at(-1).route, { pathname: host, params: {} })
  assert.equal(bridge.getRoute(), session)
  bridge.dispose()
})

test('the bridge opens only granted native edit and diagnostics destinations for its paired host', () => {
  const peer = createRpcPeer()
  const { BridgeHost } = loadArkts('webshell/BridgeHost.ets', ['BridgeHost'], { ...peer, ...bytes })
  const bridge = new BridgeHost(
    new peer.SpikeRpcClient(),
    createController(),
    manifest,
    meta,
    `/h/${hostId}`
  )
  const nativePages = []
  bridge.setNativeNavigation((page, replace) => nativePages.push([page, replace]))
  bridge.onPushChannelReady()
  post(bridge, { type: 'ready' })
  post(bridge, { type: 'notify', name: 'navigate', href: `/h/${hostId}/edit` })
  post(bridge, {
    type: 'notify',
    name: 'navigate',
    href: `/connection-log?hostId=${hostId}`,
    replace: true
  })
  post(bridge, { type: 'notify', name: 'location', href: `/h/${hostId}/edit` })
  post(bridge, { type: 'notify', name: 'navigate', href: `/h/${'b'.repeat(32)}/edit` })
  post(bridge, {
    type: 'notify',
    name: 'navigate',
    href: `/connection-log?hostId=${'b'.repeat(32)}`
  })
  post(bridge, {
    type: 'notify',
    name: 'navigate',
    href: `/connection-log?hostId=${'b'.repeat(32)}&hostId=${hostId}`
  })
  post(bridge, { type: 'notify', name: 'navigate', href: '/settings' })
  assert.deepEqual(nativePages, [
    ['edit-host', false],
    ['connection-log', true]
  ])
  assert.equal(bridge.getRoute(), `/h/${hostId}`)

  const ungranted = new BridgeHost(
    new peer.SpikeRpcClient(),
    createController(),
    { ...manifest, routes: [] },
    meta,
    `/h/${hostId}`
  )
  ungranted.setNativeNavigation((page, replace) => nativePages.push([page, replace]))
  ungranted.onPushChannelReady()
  post(ungranted, { type: 'ready' })
  post(ungranted, { type: 'notify', name: 'navigate', href: `/h/${hostId}/edit` })
  assert.deepEqual(nativePages, [
    ['edit-host', false],
    ['connection-log', true]
  ])
})

test('the bridge offers preview links only from a granted user navigation', () => {
  const peer = createRpcPeer()
  const { BridgeHost } = loadArkts('webshell/BridgeHost.ets', ['BridgeHost'], {
    ...peer,
    ...bytes,
    url: { URL: { parseURL: (target) => new URL(target) } }
  })
  const bridge = new BridgeHost(
    new peer.SpikeRpcClient(),
    createController(),
    {
      ...manifest,
      routes: [
        { ...manifest.routes[0], optionalGrants: ['externalNavigation'] },
        { pathname: '/h/[hostId]/session/[worktreeId]', grants: ['navigate'], optionalGrants: [] }
      ]
    },
    meta,
    `/h/${hostId}`
  )
  const opened = []
  const open = async (target) => {
    opened.push(target)
  }
  const haptics = async () => {}
  bridge.onPushChannelReady()
  bridge.setDeviceNotifies(open, haptics)
  bridge.offerExternalNavigation('https://unwired.example', true, true, false, 'GET')
  bridge.setDeviceNotifies(open, haptics, true)
  post(bridge, { type: 'ready' })
  bridge.offerExternalNavigation('https://example.com', true, true, false, 'GET')
  bridge.offerExternalNavigation('mailto:review@example.com', true, true, false, 'GET')
  bridge.offerExternalNavigation('https://subframe.example', false, true, false, 'GET')
  bridge.offerExternalNavigation('https://script.example', true, false, false, 'GET')
  bridge.offerExternalNavigation('https://redirect.example', true, true, true, 'GET')
  bridge.offerExternalNavigation('https://form.example', true, true, false, 'POST')
  bridge.offerExternalNavigation('javascript:alert(1)', true, true, false, 'GET')
  post(bridge, { type: 'notify', name: 'location', href: `/h/${hostId}/session/workspace` })
  bridge.offerExternalNavigation('https://ungranted.example', true, true, false, 'GET')
  assert.deepEqual(opened, ['https://example.com/', 'mailto:review@example.com'])
})

test('a socket close reconnects the supervised session, and stop clears a retry still waiting', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const peer = createRpcPeer()
  const { HostSession } = loadArkts('transport/HostSession.ets', ['HostSession'], {
    ...peer,
    directPath: () => 'lan',
    LOG_LEVEL_INFO: 'info',
    LOG_LEVEL_SUCCESS: 'success',
    LOG_LEVEL_WARN: 'warn'
  })
  const session = new HostSession(meta, 'synthetic-token')
  const phases = []
  let connected
  session.addListener((phase) => {
    phases.push(phase)
    if (phase === 'connected') {
      connected()
    }
  })
  let connection = new Promise((resolve) => {
    connected = resolve
  })
  session.start()
  await connection
  peer.close()
  connection = new Promise((resolve) => {
    connected = resolve
  })
  t.mock.timers.tick(1000)
  await connection
  // The replacement drops too, leaving a retry waiting on its timer when the session is stopped.
  peer.close()
  assert.equal(session.getPhase(), 'reconnecting')
  assert.notEqual(session.reconnectTimer, -1)
  session.stop()
  // The timer is cleared, not left to find a stopped session when it fires.
  assert.equal(session.reconnectTimer, -1)
  t.mock.timers.tick(10000)
  await new Promise(setImmediate)
  assert.deepEqual(phases, [
    'connecting',
    'handshaking',
    'connected',
    'reconnecting',
    'reconnecting',
    'handshaking',
    'connected',
    'reconnecting',
    'stopped'
  ])
})

test('a network change replaces a stranded handshake and ignores the old socket closing', async (t) => {
  const previousPath = createRpcPeer({ authenticate: false })
  const currentPath = createRpcPeer()
  let availablePath = previousPath
  let now = 10_000
  // Constructed through whichever path is current, so the session's next socket comes from the new one.
  function PathRpcClient() {
    return new availablePath.SpikeRpcClient()
  }
  const { HostSession } = loadArkts('transport/HostSession.ets', ['HostSession'], {
    ...currentPath,
    SpikeRpcClient: PathRpcClient,
    Date: { now: () => now },
    directPath: () => 'lan',
    LOG_LEVEL_INFO: 'info',
    LOG_LEVEL_SUCCESS: 'success',
    LOG_LEVEL_WARN: 'warn'
  })
  const session = new HostSession(meta, 'synthetic-token')
  t.after(() => session.stop())
  session.start()
  assert.equal(session.getPhase(), 'handshaking')

  availablePath = currentPath
  now += 3000
  session.revive(true)
  await new Promise(setImmediate)
  assert.equal(session.getPhase(), 'connected')
  previousPath.close()
  assert.equal(session.getPhase(), 'connected')
})

// ---- Session contracts from the Relay and Direct review ----

const relayCell = {
  directorUrl: 'https://director.example',
  cellUrl: 'https://cell.example',
  relayHostId: 'relay',
  assignmentEpoch: 1
}

function relayReachabilityClass() {
  return loadArkts('diagnostics/ConnectionDiagnostics.ets', ['RelayHostReachability'], {
    upstream: require('../../entry/src/main/ets/vendor/connection-diagnostics.js'),
    url: { URL },
    utf8Encode: (text) => new TextEncoder().encode(text),
    utf8Decode: (bytes) => new TextDecoder().decode(bytes)
  }).RelayHostReachability
}

/** A HostSession over whatever socket the test scripts; a test adds the storage its session reaches. */
function sessionClass(bindings) {
  return loadArkts('transport/HostSession.ets', ['HostSession'], {
    RelayHostReachability: relayReachabilityClass(),
    RelayDirectorRefusedError: class extends Error {},
    directPath: () => 'lan',
    relayConnectUrl: () => 'wss://cell.example',
    settleRuntimeCapabilities: async () => {},
    fflateModule: {},
    appendLog: async () => {},
    readDirectAlternatives: async () => null,
    LOG_LEVEL_INFO: 'info',
    LOG_LEVEL_SUCCESS: 'success',
    LOG_LEVEL_WARN: 'warn',
    LOG_LEVEL_ERROR: 'error',
    ...bindings
  }).HostSession
}

/** Lets the event loop turn until the session reports `phase`, within a bound. */
async function settledOn(session, phase) {
  for (let turn = 0; turn < 50 && session.getPhase() !== phase; turn++) {
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
  assert.equal(session.getPhase(), phase)
}

test('an explicit 4401 refusal is published at once, but never over a latched sign-out', () => {
  const RelayHostReachability = relayReachabilityClass()
  const fresh = new RelayHostReachability()
  fresh.record(4401, '', true, true)
  assert.equal(fresh.current(), 'credential-refused')

  const signedOut = new RelayHostReachability()
  signedOut.record(4404, 'signed-out')
  signedOut.record(4401, '', true, true)
  assert.equal(signedOut.current(), 'signed-out')
})

test('a Direct session opens while the Relay credential is still being read, which a Relay dial reads again', async (t) => {
  let directAnswers = true
  const dials = []
  // How many credential reads had been made when the Relay dial took its credential.
  let readsAtDial = -1
  let reads = []
  class Client {
    setFflate() {}
    setLogSink() {}
    onSocketClosed() {}
    configureRelay(config) {
      this.relay = config
      readsAtDial = reads.length
    }
    async connect() {
      if (!this.relay) {
        if (!directAnswers) {
          throw new Error('Direct connection unavailable')
        }
        return
      }
      dials.push(this.relay.credential)
    }
    getRelayCloseCode() {
      return 0
    }
    getRelayCloseReason() {
      return ''
    }
    relayCredentialRejected() {
      return false
    }
    getDeadlineFailure() {
      return ''
    }
    authenticationRejected() {
      return false
    }
    close() {}
  }
  const desktop = { ...meta, endpoint: 'ws://desktop.example', relay: relayCell }

  // The read made ahead of a Relay fallback has not answered.
  let answer
  const HostSession = sessionClass({
    SpikeRpcClient: Client,
    getDeviceToken: async () => 'device-token',
    getRelayCredential: () => {
      reads.push('read')
      return new Promise((resolve, reject) => {
        answer = { resolve, reject }
      })
    }
  })
  const session = new HostSession(desktop, 'device-token', undefined, {})
  t.after(() => session.stop())
  session.start()
  await settledOn(session, 'connected')
  assert.equal(session.getActivePath(), 'lan')
  assert.deepEqual(reads, ['read'])
  // A read that then fails leaves the credential unloaded, as an absent one is.
  answer.reject(new Error('Relay credential storage is unavailable'))
  for (let turn = 0; turn < 10; turn++) {
    await new Promise(setImmediate)
  }
  assert.equal(session.credential, null)

  // Direct fails under a credential loaded earlier: the Relay dial reads the stored one afresh.
  reads.length = 0
  directAnswers = false
  const stored = { token: 'stored', version: 2, expiresAt: 4102444800000 }
  const RelaySession = sessionClass({
    SpikeRpcClient: Client,
    getDeviceToken: async () => 'device-token',
    getRelayCredential: async () => {
      reads.push('read')
      return { ...stored }
    }
  })
  const relayed = new RelaySession(
    desktop,
    'device-token',
    { ...stored, token: 'loaded earlier' },
    {}
  )
  t.after(() => relayed.stop())
  relayed.start()
  await settledOn(relayed, 'connected')
  assert.equal(relayed.getActivePath(), 'relay')
  // Direct read none: the one read there was supplied the Relay dial, with what is stored now.
  assert.equal(readsAtDial, 1)
  assert.deepEqual(dials, ['stored'])
})

test('the connection log keeps a confirmed Relay refusal apart from a bare 4401 close', async (t) => {
  for (const confirmed of [true, false]) {
    const logged = []
    class Client {
      setFflate() {}
      setLogSink() {}
      onSocketClosed() {}
      configureRelay() {
        this.relay = true
      }
      async connect() {
        if (!this.relay) {
          throw new Error('Direct connection unavailable')
        }
        throw new Error('Relay closed the dial')
      }
      getRelayCloseCode() {
        return 4401
      }
      getRelayCloseReason() {
        return ''
      }
      relayCredentialRejected() {
        return Boolean(this.relay) && confirmed
      }
      getDeadlineFailure() {
        return ''
      }
      authenticationRejected() {
        return false
      }
      close() {}
    }
    const credential = { token: 'resume', version: 1, expiresAt: 4102444800000 }
    const HostSession = sessionClass({
      SpikeRpcClient: Client,
      appendLog: async (...args) => {
        logged.push(args.slice(5))
      },
      getDeviceToken: async () => 'device-token',
      getRelayCredential: async () => ({ ...credential })
    })
    const session = new HostSession(
      { ...meta, endpoint: 'ws://desktop.example', relay: relayCell },
      'device-token',
      credential,
      {}
    )
    t.after(() => session.stop())
    session.start()
    for (
      let turn = 0;
      turn < 50 && !logged.some(([code]) => code === 'relay-dial-failed');
      turn++
    ) {
      await new Promise((resolve) => setTimeout(resolve, 2))
    }
    assert.deepEqual(
      logged.find(([code]) => code === 'relay-dial-failed'),
      ['relay-dial-failed', 'relay', 4401, confirmed]
    )
  }
})

/** A session client that records each dial with its budget and answers it as `answer` says. A Relay dial
 *  reports `relayCloseCode`, which 0 leaves to a director retry and any other code ends. */
function dialRecorder(dials, answer) {
  return class {
    constructor(timeout) {
      this.timeout = timeout
    }
    setFflate() {}
    setLogSink() {}
    onSocketClosed(handler) {
      this.closed = handler
    }
    configureRelay() {
      this.relay = true
    }
    getRelayCloseCode() {
      return this.relayCloseCode ?? 0
    }
    getRelayCloseReason() {
      return ''
    }
    relayCredentialRejected() {
      return false
    }
    getDeadlineFailure() {
      return this.timedOut ? 'connect-timeout' : ''
    }
    authenticationRejected() {
      return false
    }
    close() {}
    async connect(endpoint) {
      const dial = { path: this.relay ? 'relay' : endpoint, timeout: this.timeout }
      dials.push(dial)
      await answer(dial, this)
    }
  }
}

/** Lets the dial in flight fail and arm its timer, runs that timer, `ms` of it, and lets the dial it
 *  starts settle. */
async function nextDial(t, ms = 0) {
  await turns()
  t.mock.timers.tick(ms)
  await turns()
}

async function turns() {
  for (let turn = 0; turn < 4; turn++) {
    await new Promise(setImmediate)
  }
}

test('every Direct endpoint of one attempt group shares a deadline before Relay is tried', async (t) => {
  let now = 1_000_000
  const dials = []
  let silent = new Set()
  let refused = new Set()
  const Client = dialRecorder(dials, async (dial, client) => {
    if (dial.path === 'relay') {
      return
    }
    if (silent.has(dial.path)) {
      now += dial.timeout
      client.timedOut = true
      throw new Error('deadline')
    }
    if (refused.has(dial.path)) {
      now += 500
      throw new Error('connection refused')
    }
  })
  const HostSession = sessionClass({ SpikeRpcClient: Client, Date: { now: () => now } })
  const desktop = {
    ...meta,
    endpoint: 'ws://desk-a.example',
    directAlternatives: ['ws://desk-b.example', 'ws://desk-c.example'],
    relay: relayCell
  }
  const credential = { token: 'resume', version: 1, expiresAt: now + 365 * 86400000 }
  const connect = async () => {
    const session = new HostSession(desktop, 'device-token', credential)
    t.after(() => session.stop())
    const startedAt = now
    session.start()
    await settledOn(session, 'connected')
    assert.equal(session.getActivePath(), 'relay')
    return now - startedAt
  }

  // Three endpoints that never answer: one deadline, not one each.
  silent = new Set([desktop.endpoint, ...desktop.directAlternatives])
  assert.equal(await connect(), 10000)
  assert.deepEqual(dials, [
    { path: 'ws://desk-a.example', timeout: 10000 },
    { path: 'relay', timeout: 30000 }
  ])

  // A fast refusal leaves what it did not use to the next endpoint, and to no third one.
  dials.length = 0
  silent = new Set(['ws://desk-b.example'])
  refused = new Set(['ws://desk-a.example'])
  assert.equal(await connect(), 10000)
  assert.deepEqual(dials, [
    { path: 'ws://desk-a.example', timeout: 10000 },
    { path: 'ws://desk-b.example', timeout: 9500 },
    { path: 'relay', timeout: 30000 }
  ])
})

test('a Direct group that Relay took over from is over once Relay fails: the next has a budget of its own', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1_000_000
  const dials = []
  const Client = dialRecorder(dials, async (dial, client) => {
    if (dial.path === 'relay') {
      // A close that is neither retried through the director nor a refusal.
      client.relayCloseCode = 1008
      now += 1000
      throw new Error('Relay closed the dial')
    }
    if (dial.path === 'ws://desk-a.example') {
      now += 500
      throw new Error('connection refused')
    }
    now += dial.timeout
    client.timedOut = true
    throw new Error('deadline')
  })
  const HostSession = sessionClass({ SpikeRpcClient: Client, Date: { now: () => now } })
  const desktop = {
    ...meta,
    endpoint: 'ws://desk-a.example',
    directAlternatives: ['ws://desk-b.example'],
    relay: relayCell
  }
  const credential = { token: 'resume', version: 1, expiresAt: now + 365 * 86400000 }
  const session = new HostSession(desktop, 'device-token', credential)
  t.after(() => session.stop())
  session.start()
  await nextDial(t)
  await nextDial(t)
  assert.deepEqual(dials, [
    { path: 'ws://desk-a.example', timeout: 10000 },
    { path: 'ws://desk-b.example', timeout: 9500 },
    { path: 'relay', timeout: 30000 }
  ])

  // The group's budget was spent before Relay was tried. Direct comes back after the backoff, from the
  // primary endpoint, and is given ten seconds again: not the millisecond the spent budget left.
  await nextDial(t, 4000)
  assert.deepEqual(dials[3], { path: 'ws://desk-a.example', timeout: 10000 })
})

test('without a Relay to fall back on, an endpoint whose budget ran out gives way to the next one', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1_000_000
  const dials = []
  const Client = dialRecorder(dials, async (dial, client) => {
    if (dials.length >= 4) {
      return
    }
    if (dial.path === 'ws://desk-a.example') {
      now += 500
      throw new Error('connection refused')
    }
    now += dial.timeout
    client.timedOut = true
    throw new Error('deadline')
  })
  const HostSession = sessionClass({ SpikeRpcClient: Client, Date: { now: () => now } })
  const desktop = {
    ...meta,
    endpoint: 'ws://desk-a.example',
    directAlternatives: ['ws://desk-b.example', 'ws://desk-c.example']
  }
  const session = new HostSession(desktop, 'device-token')
  t.after(() => session.stop())
  session.start()
  await nextDial(t)
  await nextDial(t)
  // The primary's refusal leaves its budget to the next endpoint. Once that budget is spent, the endpoint
  // after it is not skipped for the primary: it gets a budget of its own.
  assert.deepEqual(dials, [
    { path: 'ws://desk-a.example', timeout: 10000 },
    { path: 'ws://desk-b.example', timeout: 9500 },
    { path: 'ws://desk-c.example', timeout: 10000 }
  ])

  // Each has had one: the group starts over from the primary, after the backoff.
  await nextDial(t, 4000)
  assert.deepEqual(dials[3], { path: 'ws://desk-a.example', timeout: 10000 })
})

test('an endpoint chosen inside the budget of its group gives way to Relay if that budget is spent before it is dialed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1_000_000
  const dials = []
  const Client = dialRecorder(dials, async (dial, client) => {
    if (dials.length === 3) {
      return
    }
    if (dial.path === 'relay') {
      // A close that is neither retried through the director nor a refusal.
      client.relayCloseCode = 1008
      now += 1000
      throw new Error('Relay closed the dial')
    }
    // The primary fails a millisecond inside the budget of its group.
    now += dial.timeout - 1
    client.timedOut = true
    throw new Error('deadline')
  })
  const HostSession = sessionClass({ SpikeRpcClient: Client, Date: { now: () => now } })
  const desktop = {
    ...meta,
    endpoint: 'ws://desk-a.example',
    directAlternatives: ['ws://desk-b.example'],
    relay: relayCell
  }
  const credential = { token: 'resume', version: 1, expiresAt: now + 365 * 86400000 }
  const session = new HostSession(desktop, 'device-token', credential)
  t.after(() => session.stop())
  session.start()
  // The endpoint chosen after that failure is dialed once the event loop comes round, after the budget ended.
  await turns()
  now += 2
  await nextDial(t)
  // The budget is spent: Relay is tried, and the primary does not open a group of its own.
  assert.deepEqual(dials.slice(0, 2), [
    { path: 'ws://desk-a.example', timeout: 10000 },
    { path: 'relay', timeout: 30000 }
  ])

  // Once Relay fails, the Direct group after it has a budget of its own, from the primary.
  await nextDial(t, 2000)
  assert.deepEqual(dials[2], { path: 'ws://desk-a.example', timeout: 10000 })
  assert.equal(session.getPhase(), 'connected')

  // Without a usable Relay, the endpoint chosen has the next budget instead of the primary.
  dials.length = 0
  const Direct = dialRecorder(dials, async (dial, client) => {
    if (dials.length === 2) {
      return
    }
    now += dial.timeout - 1
    client.timedOut = true
    throw new Error('deadline')
  })
  const Unrelayed = sessionClass({ SpikeRpcClient: Direct, Date: { now: () => now } })
  const unrelayed = new Unrelayed({ ...desktop, relay: undefined }, 'device-token')
  t.after(() => unrelayed.stop())
  unrelayed.start()
  await turns()
  now += 2
  await nextDial(t)
  assert.deepEqual(dials, [
    { path: 'ws://desk-a.example', timeout: 10000 },
    { path: 'ws://desk-b.example', timeout: 10000 }
  ])
  assert.equal(unrelayed.getPhase(), 'connected')
})

test('without a usable Relay, a Direct connection that dropped is dialed again on its own endpoint before an endpoint that never answered', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1_000_000
  const dials = []
  const primary = 'ws://desk-a.example'
  const other = 'ws://desk-b.example'
  let answering = new Set()
  let refusing = new Set()
  let carried
  const Client = dialRecorder(dials, async (dial, client) => {
    if (answering.has(dial.path)) {
      carried = client
      return
    }
    if (refusing.has(dial.path)) {
      now += 500
      throw new Error('connection refused')
    }
    now += dial.timeout
    client.timedOut = true
    throw new Error('deadline')
  })
  const HostSession = sessionClass({ SpikeRpcClient: Client, Date: { now: () => now } })
  const desktop = { ...meta, endpoint: primary, directAlternatives: [other] }
  const open = () => {
    const session = new HostSession(desktop, 'device-token')
    t.after(() => session.stop())
    return session
  }
  const session = open()

  // The primary does not answer, so the alternative connects on a budget of its own.
  answering = new Set([other])
  session.start()
  await nextDial(t)
  await nextDial(t)
  assert.equal(session.getPhase(), 'connected')
  assert.deepEqual(dials, [
    { path: primary, timeout: 10000 },
    { path: other, timeout: 10000 }
  ])

  // Its socket closes long after that budget ended. Before the primary that never answered, its own
  // endpoint is dialed again at once, with a budget of its own.
  now += 60000
  answering = new Set()
  refusing = new Set([other])
  carried.closed()
  await nextDial(t)
  assert.deepEqual(dials[2], { path: other, timeout: 10000 })

  // Refused, it gives what is left of that budget to the primary: the rest follow in their usual order.
  refusing = new Set()
  await nextDial(t)
  assert.deepEqual(dials[3], { path: primary, timeout: 9500 })

  // The primary does not answer either. Each has had one: the group starts over after the backoff, and
  // the primary answers this time.
  answering = new Set([primary])
  await nextDial(t, 4000)
  assert.deepEqual(dials[4], { path: primary, timeout: 10000 })
  assert.equal(session.getPhase(), 'connected')

  // Answered once, the primary is no longer one that never answered: when its connection drops, the
  // next endpoint is tried first, as it is while no endpoint never answered.
  now += 60000
  answering = new Set([other])
  carried.closed()
  await nextDial(t)
  assert.deepEqual(dials[5], { path: other, timeout: 10000 })
  session.stop()

  // A primary that refused its dial is not one that never answered either.
  dials.length = 0
  answering = new Set([other])
  refusing = new Set([primary])
  const refused = open()
  refused.start()
  await nextDial(t)
  await nextDial(t)
  assert.equal(refused.getPhase(), 'connected')
  now += 60000
  answering = new Set([primary])
  refusing = new Set()
  carried.closed()
  await nextDial(t)
  assert.deepEqual(dials, [
    { path: primary, timeout: 10000 },
    { path: other, timeout: 9500 },
    { path: primary, timeout: 10000 }
  ])
})

test('a connection that closes before its first health probe keeps the pacing of the retries', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1_000_000
  const dials = []
  let carried
  const Client = dialRecorder(dials, async (dial, client) => {
    if (dial.path === 'ws://desk-a.example') {
      now += dial.timeout
      client.timedOut = true
      throw new Error('deadline')
    }
    carried = client
  })
  const HostSession = sessionClass({ SpikeRpcClient: Client, Date: { now: () => now } })
  const desktop = {
    ...meta,
    endpoint: 'ws://desk-a.example',
    directAlternatives: ['ws://desk-b.example']
  }
  const session = new HostSession(desktop, 'device-token')
  t.after(() => session.stop())
  session.start()
  await nextDial(t)
  await nextDial(t)
  assert.deepEqual(dials, [
    { path: 'ws://desk-a.example', timeout: 10000 },
    { path: 'ws://desk-b.example', timeout: 10000 }
  ])

  // The endpoint connects and closes within a second, twice. Each redial waits for the backoff of the
  // retries before it, which grows, instead of following at once.
  let wait = 2000
  for (let round = 0; round < 2; round++) {
    now += 1000
    const count = dials.length
    carried.closed()
    await turns()
    t.mock.timers.tick(wait - 1)
    await turns()
    assert.equal(dials.length, count)
    t.mock.timers.tick(1)
    await turns()
    assert.deepEqual(dials[count], { path: 'ws://desk-b.example', timeout: 10000 })
    wait *= 2
  }

  // A connection that holds through a health probe is a stable one: its drop is dialed again at once.
  now += 60000
  carried.closed()
  await nextDial(t)
  assert.deepEqual(dials[4], { path: 'ws://desk-b.example', timeout: 10000 })
})

test('a rotation that finishes after its socket closed is adopted with its cell', async (t) => {
  let now = 1_000_000
  const credential = { token: 'resume', version: 1, expiresAt: now + 1000 }
  const rotated = { ...credential, token: 'rotated', version: 2 }
  const nextCell = { ...relayCell, cellUrl: 'https://next.example', assignmentEpoch: 2 }
  // What the credential store holds, which the rotation replaces before it answers.
  let stored = credential
  let closeSocket
  class Client {
    setFflate() {}
    setLogSink() {}
    onSocketClosed(handler) {
      closeSocket = handler
    }
    async connect() {}
    getRelayCloseCode() {
      return 0
    }
    getRelayCloseReason() {
      return ''
    }
    relayCredentialRejected() {
      return false
    }
    getDeadlineFailure() {
      return ''
    }
    authenticationRejected() {
      return false
    }
    getResumeConfirmation() {
      return null
    }
    close() {}
  }
  const HostSession = sessionClass({
    SpikeRpcClient: Client,
    Date: { now: () => now },
    getDeviceToken: async () => 'device-token',
    getRelayCredential: async () => ({ ...stored }),
    rotateRelayCredential: async () => {
      // The Direct socket drops while the rotation is being written.
      closeSocket()
      stored = rotated
      return { credential: { ...rotated }, endpoint: nextCell }
    }
  })
  const desktop = { ...meta, endpoint: 'ws://desktop.example', relay: relayCell }
  const session = new HostSession(desktop, 'device-token', { ...credential }, {})
  t.after(() => session.stop())
  const reachedConnected = new Promise((resolve) => session.addListener(resolve))
  session.start()
  await reachedConnected
  for (let turn = 0; turn < 50 && desktop.relay !== nextCell; turn++) {
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
  assert.equal(desktop.relay, nextCell)
  assert.equal(session.credential.token, 'rotated')
})

test('the shortcut editor cannot save a Tab with Ctrl or an Enter with two modifiers', () => {
  const shortcuts = require('../../entry/src/main/ets/vendor/terminal-shortcuts.js')
  const saved = (key, modifiers) => shortcuts.buildSavedTerminalShortcutKey({ key, modifiers })
  // What the sheet's Save button is enabled by: a combination that would send a plainer key's bytes.
  assert.equal(saved('tab', []).bytes, '\t')
  assert.equal(saved('tab', ['shift']).bytes, '\x1b[Z')
  for (const refused of [
    'tab with ctrl',
    'tab with ctrl+shift',
    'tab with alt+shift',
    'enter with ctrl+shift',
    'enter with ctrl+alt',
    'enter with shift+alt',
    // Escape ignores Ctrl and Shift, Backspace Shift, and a letter with Ctrl ignores Shift.
    'escape with ctrl',
    'escape with shift',
    'escape with alt+shift',
    'backspace with shift',
    'backspace with shift+alt',
    'a with ctrl+shift'
  ]) {
    const [key, held] = refused.split(' with ')
    assert.equal(saved(key, held.split('+')), null, refused)
  }
})

test('a Smart Rail opt-out survives the settings page saving its layout and reading it back', () => {
  const shortcuts = require('../../entry/src/main/ets/vendor/terminal-shortcuts.js')
  const off = shortcuts.terminalAccessoryLayout(null, false)
  off.smartRail = false
  // What the page writes for it, then what reading that back makes of it.
  const saved = JSON.parse(JSON.stringify(shortcuts.terminalAccessoryLayoutPreference(off)))
  assert.equal(saved.smartRail, false)
  assert.equal(saved.agentKeys, false)
  assert.equal(shortcuts.terminalAccessoryLayout(saved, false).smartRail, false)
  // A page that never chose keeps the default.
  const untouched = shortcuts.terminalAccessoryLayout(null, false)
  const rewritten = JSON.parse(
    JSON.stringify(shortcuts.terminalAccessoryLayoutPreference(untouched))
  )
  assert.equal(shortcuts.terminalAccessoryLayout(rewritten, false).smartRail, true)
})

test('the special-key picker and the built-in shortcut titles speak their names in the page language', () => {
  const shortcuts = require('../../entry/src/main/ets/vendor/terminal-shortcuts.js')
  const spoken = Object.fromEntries(
    shortcuts.TERMINAL_SHORTCUT_SPECIAL_KEYS.map((key) => [key.id, key.accessibilityLabel])
  )
  assert.equal(spoken.backspace, 'Backspace')
  assert.equal(spoken.arrowUp, 'Arrow up')
  assert.ok(Object.values(spoken).every((name) => typeof name === 'string' && name.length > 0))
  // A title the definitions have no line for is asked of the page, not taken from the visible label.
  const asked = []
  const translate = (key, fallback) => {
    asked.push(key)
    return `zh:${fallback}`
  }
  assert.deepEqual(shortcuts.describeBuiltInShortcut('ctrlC', translate), {
    label: 'Ctrl+C',
    title: 'zh:Interrupt terminal'
  })
  assert.equal(shortcuts.describeBuiltInShortcut('arrowUp', translate).title, 'zh:Arrow Up')
  assert.deepEqual(asked, [
    'terminal.keyDefinitions.interruptTerminal',
    'terminal.keyDefinitions.accessoryArrowUp'
  ])
  // A key whose name is not translated keeps the name it has.
  assert.equal(shortcuts.describeBuiltInShortcut('escape', translate).title, 'Escape')
})
