# Linux System Tray Implementation Plan

**Goal:** 实现已确认的 Linux 系统托盘设计。
**Architecture:** 复用 Electron Tray 与现有关闭流程；Linux 关闭前探测宿主，不可用时普通最小化。
**Tech Stack:** TypeScript、Electron、React、gdbus、现有 @orca/process-host。

## 约束

- 不新增依赖；只对 Linux 调用 gdbus，1500ms 超时。
- 所有桌面验证使用 ORCA_BACKGROUND_LAUNCH=1 和隔离显示。
- 不新增 UI wiring 单元测试，使用真实运行验证。
- 新文件 git add；每次写入不超过 100 行。

## 执行步骤

- [x] 扩展 src/main/tray/system-tray.ts：Linux 创建、32px 图标、激活、平台隔离、失败清理。
- [x] 新建 src/main/tray/linux-tray-host.ts：通过 runProcess 查询宿主注册状态。
- [x] 扩展 src/main/window/main-window/main-window-close-lifecycle.ts：异步探测、重复请求合并、退出状态复查、最小化回退。
- [x] 更新 src/shared/settings/global-settings-base.ts 的平台说明。
- [x] 更新 AppearancePane.tsx、AppearanceInterfaceSection.tsx 的托盘显示条件。
- [x] 更新 appearance-system-presence-search.ts 和 settings-navigation-interface-sections.ts 的搜索条件。
- [x] 使用隔离 Electron 脚本验证真实 Tray 与宿主探测，记录未覆盖的平台。
- [x] 运行格式化和 timeout 900 pnpm check:changed，修复本次引入的问题。
- [x] 将验证结果写入设计文档，并检查最终 diff。

实施时补充：提取 system-tray-menu.ts，并同步 AppearanceInterfaceSection.fixture.tsx；门禁 41 项通过，验证边界见设计文档。
