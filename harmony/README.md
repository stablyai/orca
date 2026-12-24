# Orca HarmonyOS（平板优先 MVP）

`harmony/` 是 Orca 的 HarmonyOS 原生伴侣客户端：ArkTS 壳负责配对、电脑列表、设置与安全容器，桌面端 Orca 通过 E2EE 直连通道下发真实的移动 Web Bundle，由 ArkWeb 在私有源上渲染完整的宿主界面。

## 当前范围

- **已实现**
  - 配对：解析 `orca://pair?code=...` / 纯配对码，支持手动粘贴与 ScanKit 系统扫码（相机扫码 + 相册识别二维码，无需额外相机权限），建立 E2EE v2（X25519 + HSalsa20 → AES-256-GCM）直连，校验桌面端协议版本与 `mobileWeb.bundle.v1` 能力。
  - 凭据保存：电脑配置保存在 Preferences，设备 token 保存在 AssetStoreKit。
  - 电脑列表 / 编辑：重命名、修改连接地址（无需重新配对）、两步确认移除、自动连接与状态显示。
  - 设置：外观（跟随系统/浅色/深色）、界面语言（12 种）、关于信息、内建加密/协议自检（17 项）。
  - 直连传输：WebSocket + E2EE v2 握手、RPC 请求/响应、流式订阅、自动重连与订阅重放、`terminal.*` 与 `browser.screencast` 二进制帧解码。
  - Web Bundle：`mobileWeb.bundle.manifest` / `.chunk` 下载、逐资源 SHA-256 与长度校验、磁盘缓存复用（`web-bundles/<hostId>/<buildId>`）。
  - ArkWeb 宿主容器：`orca-mobile-web://<sessionId>` 私有源、`WebSchemeHandler` 本地响应、CSP、document-start/首脚本网络 API 阻断（WebSocket/WebRTC/service worker）、`javaScriptProxy` + `WebMessagePort` 桥接 `orcaBridge`。
  - Bridge v1：`ready`/`init`/`state`/`request`/`subscribe`/`cancel`/`ack`/`notify`/`close`；请求/订阅上限、大回复分片（640 KiB 帧 / 8 MiB 回复）、事件序号、二进制 screencast 事件转发、页面客户端身份占位符替换、页面存储持久化。
  - 路由与授权：按 manifest 路由表计算可服务路由与 `pageRouteGrants`，平板宿主区模式下合并已实现授权；支持 `/h/[hostId]` 及其全部本地跳转路由（会话、终端、文件、审查等，所需授权已实现的路由）。
  - 原生动词：`native.clipboard.write/read`、`native.media.pick/read/release/name/skipped`、`native.audio.start/read/stop`、`native.storage.read`。
- **未包含 / 已知限制**
  - 仅支持桌面端直连（本地局域网/转发/公网直连端点），**不含 Relay、推送、设备密钥/旧版协议兼容**。
  - 未实现可选原生动词：`native.sharedagents.act`、`native.pdf.view`、`native.document.view`、`native.file.share`、`native.image.act`、`native.speech.act`、`native.a11y.announce`、`native.link.open`、`native.store.rows`、`native.pairings.installations` 以及 `terminalKeyRail`。依赖必选授权中 `native.sharedagents.act` 的共享会话路由因此不可服务。
  - 未实现 `transport.compressed-frames.v1`（gzip 帧压缩）。`rpc.callInParts` 由桌面端服务端处理，客户端本身不声明 `rpc.staged-reply.v1`。
  - 浏览器 screencast 的二进制转发已在 Bridge 层实现，但暂无独立自动化测试覆盖。
  - `native.clipboard.read` 依赖系统剪贴板读取授权；未声明受限权限 `READ_PASTEBOARD` 时读取会失败并由页面提示。`native.media.pick` 的 `clipboard` 来源暂返回空列表。
  - 录音暂不转发系统打断事件（`interruption` 恒为 `null`）；媒体选择器只支持系统图库/文件选择器，宽度/高度元数据未回填。
  - 页面内部导航完全由 Web 页面负责；原生侧不执行 `notify navigate` / `navigate-back`，系统返回键/顶栏返回键直接回到电脑列表。
  - 页面存储仅保存页面通过 `notify storage` 写入的键值（用于草稿/最近访问等）。
  - 平板横屏布局优先；窄屏回退到原生单栏电脑列表，宿主界面仍由 ArkWeb 渲染。

## 目录结构

```
harmony/
├── entry/src/main/ets/
│   ├── entryability/EntryAbility.ets      # 初始化设置/配色、注册自定义 scheme
│   ├── pages/Index.ets                    # 平板双栏壳：电脑列表、配对、设置、编辑、宿主
│   ├── components/                        # Pairing/Settings/HostEdit/HostRow/HostShell/WebShellView
│   └── core/
│       ├── crypto/                        # X25519、HSalsa20、HKDF、AES-256-GCM、E2EE v2
│       ├── transport/                     # WebSocket、RPC/流、终端与 screencast 二进制解码
│       ├── protocol/                      # 配对码解析
│       ├── storage/                       # HostStore(AssetStoreKit)、SettingsStore
│       ├── web-shell/                     # Bundle 下载/缓存、路由授权、Bridge、原生动词、常量子系统
│       └── selftest.ets                   # 内建协议/密码学自检
└── tools/test-host.mjs                    # 本地确定性测试宿主（E2EE + RPC + fake workspace/terminal）
```

## 构建与运行

环境：DevEco Studio / HarmonyOS SDK API 26、`hdc`、`devecocli`，模拟器或真机（平板）。

```bash
# 1. 在仓库根目录构建真实的移动 Web Bundle（输出到 out/mobile-web）
pnpm install --frozen-lockfile --ignore-scripts
pnpm build:mobile-web

# 2. 启动本地测试宿主（默认端口 6799，日志打印 pairing code / pairing url）
node harmony/tools/test-host.mjs

# 3. 构建并安装到设备（在 harmony 目录执行）
cd harmony
devecocli build
devecocli run --device "MatePad Pro 13"
```

首次打开应用后点击「＋ 配对电脑」，输入测试宿主日志里的 `pairing code` 或 `pairing url`。配对成功后左侧出现电脑，点击即可下载并打开宿主界面。测试宿主默认把端点宣告为 `ws://10.0.2.2:6799`（模拟器访问宿主机地址）；真机请编辑电脑地址为宿主机局域网 IP。

也可连接真实桌面端 Orca：在桌面端生成移动配对码（QR/链接），将链接或 code 粘贴到配对面板即可。桌面端需支持 `mobileWeb.bundle.v1`（协议 v3 / 页面版本 ≥ 1）。

## 测试宿主说明

`tools/test-host.mjs` 不依赖仓库桌面端构建，固定使用确定的测试密钥，提供：

- E2EE v2 握手与认证
- `status.get`、`runtime.clientCapabilities.update`、`mobileWeb.bundle.*`
- `worktree.ps` / `worktree.show` / `repo.list` / `projectGroup.list` 的最小假数据
- `session.tabs.list` / `session.tabs.subscribe` / `terminal.list` / `terminal.subscribe`（先发 scrollback 快照再发输出）与 `terminal.send` 回显

它用于在没有桌面端实例时验证配对、Bundle 下载、ArkWeb 私有源、Bridge 协议、会话跳转、终端渲染与返回流程。

## 安全说明

- 设备 token 存入 AssetStoreKit；Preferences 仅保存电脑元数据、设置与页面存储草稿。
- 宿主 Web Bundle 每个资源都按 manifest 声明的 SHA-256 与字节数校验后才落盘；渲染时只从校验过的 generation 目录响应。
- Web 内容运行在每次会话随机生成的私有源 `orca-mobile-web://<sessionId>` 下，响应带严格 CSP、`Cache-Control: no-store`、`Referrer-Policy: no-referrer` 与 `X-Content-Type-Options: nosniff`；首脚本注入网络 API 阻断并安装 `orcaBridge`。
- 页面只能通过 WebMessagePort 调用允许的原生动词与 RPC 方法；客户端身份占位符在原生侧替换为已认证设备身份。
