# Linux 系统托盘支持

## 范围与行为

- Linux 桌面启动后创建 Electron Tray，复用现有菜单、恢复窗口和活动提醒。
- 默认关闭窗口仍走现有退出流程；开启“关闭时最小化到托盘”后允许后台驻留。
- 设置继续使用 minimizeToTrayOnClose，不增加配置迁移。
- Windows 与 macOS 的现有行为保持兼容；Web 和移动端不显示此桌面设置。
- 远程工作区不影响本地托盘，退出仍使用现有会话清理策略。

## 方案选择

采用扩展现有 system-tray 模块的方案，避免维护第二套菜单和生命周期。
仅解除平台限制会误入 macOS 分支，因此必须同时收紧平台判断。
独立原生 Linux 托盘进程会增加打包和跨发行版维护成本，本次不采用。

## 实现设计

1. Linux 使用 32px 应用图标，复用活动角标；Windows 保持 16px。
2. Linux 绑定 Electron activation 对应的 click 事件，菜单始终保留“打开 Orca”。
3. macOS 的外观监听、宿主状态记录、图标可见性记录仅在 darwin 执行。
4. Linux 创建失败记录警告并返回空值，不能阻止应用启动。
5. 关闭时检查活跃 Tray 和 StatusNotifierWatcher 的 IsStatusNotifierHostRegistered。
   通过已有进程封装调用 gdbus，超时 1500ms，失败按不可用处理，不新增依赖。
6. 无宿主、gdbus 缺失或探测失败时，退回普通最小化，保留任务栏恢复入口。
   GtkStatusIcon 回退仍可显示图标，但无法确认宿主时不隐藏窗口。
7. 探测异步执行，合并重复关闭请求；结果返回后重新检查退出、窗口和设置状态。
8. 保留首次隐藏通知；普通最小化时不发送“已驻留托盘”通知。
9. 设置界面、设置搜索、导航的托盘条件同时覆盖 Linux 原生桌面。

## 兼容性边界

Electron 使用 StatusNotifierItem，缺少支持时可退回 GtkStatusIcon。
图标能否显示由桌面环境决定；应用不会自动安装桌面扩展。
宿主注册状态不等同于图标像素可见，也无法保证之后宿主不会退出。
窗口已隐藏后桌面宿主消失的自动恢复不在本次范围，仍可重新启动应用恢复窗口。
Linux activation 可能来自单击或双击，不承诺统一鼠标手势。
参考：https://www.electronjs.org/docs/latest/api/tray （2026-12-02 核对）。

## 验收

- Linux 创建 Tray，菜单包含打开与退出；活动状态可更新图标。
- 开关关闭时遵循原有退出；开启时有宿主隐藏，无宿主最小化。
- 明确退出和崩溃恢复不能被异步托盘探测拦截。
- 原有 Windows/macOS 托盘分支保持隔离。
- 在隔离显示环境运行 Electron 验证，禁止抢占用户桌面焦点。
- 执行 ORCA_BACKGROUND_LAUNCH=1 timeout 900 pnpm check:changed。

## 实施与验证结果

2026-12-02 已完成上述改动。菜单构建提取到 system-tray-menu.ts，避免原模块超过行数限制；设置预览组件同步更新属性。

- 工具链：使用本机 Node 24.22.1、项目指定 pnpm 12.18.0 与 Electron 45.4.1。
- 门禁：`ORCA_BACKGROUND_LAUNCH=1 timeout 900 pnpm check:changed --base=HEAD`，41 项全部通过（73.7 秒）。
- 真实运行：将当前托盘代码用 esbuild 打包，在独立 dbus-run-session 和 Xvfb 中运行 Electron。
- 无宿主与测试宿主两个场景均通过：创建、重复创建复用、激活事件、菜单更新、活动角标更新、宿主探测、销毁。
- 测试宿主使用 Gio 实现 StatusNotifierWatcher，实际收到 Electron 的注册请求。
- 关闭流程使用真实隐藏 BrowserWindow，记录实际 hide/minimize 调用并执行原生方法；两个宿主场景均通过。
- 关闭流程覆盖：原生关闭、自定义关闭 IPC、重复关闭合并、开关关闭、探测期间主动退出。
- 临时验证脚本和日志位于 `/tmp/orca-linux-tray-tools/`；不加入产品代码。
- 未执行真实桌面面板截图、GNOME/KDE/Wayland 组合验收和 Windows/macOS 实机验证。
- 本机未提供项目要求的 electron 技能，因此未执行 Orca 渲染界面验收；设置改动通过类型、格式、质量和相关测试检查。
- 本次只修改源码，没有生成安装包，也没有替换当前安装的 Orca。
