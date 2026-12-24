import { HostManager } from '../core/app/host-manager';
import { HostProfile } from '../core/model/host';
import {
  AppearanceSetting,
  AppSettings,
  loadSettings,
  saveAppearance,
  saveUiLanguage
} from '../core/storage/settings-store';
import { HostStore } from '../core/storage/host-store';
import { HostEditPanel } from '../components/HostEditPanel';
import { HostRow } from '../components/HostRow';
import { HostShellPanel } from '../components/HostShellPanel';
import { PairingPanel } from '../components/PairingPanel';
import { SettingsPanel } from '../components/SettingsPanel';

@Entry
@Component
struct Index {
  @State hosts: HostProfile[] = [];
  @State currentView: string = 'hosts';
  @State activeHostId: string = '';
  @State editingHostId: string = '';
  @State settings: AppSettings = { appearance: 'system', uiLanguage: 'system' };
  @State isWide: boolean = true;
  private hostUnsubscribers: (() => void)[] = [];

  aboutToAppear(): void {
    this.settings = loadSettings();
    this.hosts = HostStore.list();
    this.attachHosts();
  }

  aboutToDisappear(): void {
    for (let index = 0; index < this.hostUnsubscribers.length; index++) {
      this.hostUnsubscribers[index]();
    }
    this.hostUnsubscribers = [];
  }

  onBackPress(): boolean {
    if (this.currentView !== 'hosts') {
      this.currentView = 'hosts';
      return true;
    }
    return false;
  }

  private attachHosts(): void {
    for (let index = 0; index < this.hostUnsubscribers.length; index++) {
      this.hostUnsubscribers[index]();
    }
    this.hostUnsubscribers = [];
    for (let index = 0; index < this.hosts.length; index++) {
      const host = this.hosts[index];
      HostManager.autoConnect(host);
    }
  }

  private reloadHosts(): void {
    this.hosts = HostStore.list();
  }

  private activeHost(): HostProfile | null {
    for (let index = 0; index < this.hosts.length; index++) {
      if (this.hosts[index].id === this.activeHostId) {
        return this.hosts[index];
      }
    }
    return null;
  }

  private editingHost(): HostProfile | null {
    for (let index = 0; index < this.hosts.length; index++) {
      if (this.hosts[index].id === this.editingHostId) {
        return this.hosts[index];
      }
    }
    return null;
  }

  private openHost(host: HostProfile): void {
    this.activeHostId = host.id;
    this.currentView = 'host';
  }

  private handlePaired(host: HostProfile): void {
    this.reloadHosts();
    this.attachHosts();
    this.openHost(host);
  }

  private handleAppearance(appearance: AppearanceSetting): void {
    const next: AppSettings = {
      appearance: appearance,
      uiLanguage: this.settings.uiLanguage
    };
    this.settings = next;
    saveAppearance(appearance);
  }

  private handleLanguage(language: string): void {
    const next: AppSettings = {
      appearance: this.settings.appearance,
      uiLanguage: language
    };
    this.settings = next;
    saveUiLanguage(language);
  }

  @Builder
  sidebar() {
    Column({ space: 14 }) {
      Column({ space: 2 }) {
        Text('Orca')
          .fontSize(26)
          .fontWeight(FontWeight.Bold)
          .fontColor($r('app.color.text_primary'))
        Text('HarmonyOS · 平板客户端')
          .fontSize(12)
          .fontColor($r('app.color.text_muted'))
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%')

      Row() {
        Text('电脑')
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_secondary'))
        Blank()
        Text(this.hosts.length.toString())
          .fontSize(12)
          .fontColor($r('app.color.text_muted'))
      }
      .width('100%')

      if (this.hosts.length === 0) {
        Column({ space: 6 }) {
          Text('还没有配对的电脑')
            .fontSize(14)
            .fontColor($r('app.color.text_secondary'))
          Text('配对后即可在这里打开 Orca 的宿主界面。')
            .fontSize(12)
            .fontColor($r('app.color.text_muted'))
            .lineHeight(18)
        }
        .padding(12)
        .width('100%')
        .borderRadius(10)
        .backgroundColor($r('app.color.bg_raised'))
        .alignItems(HorizontalAlign.Start)
      } else {
        Scroll() {
          Column({ space: 8 }) {
            ForEach(this.hosts, (host: HostProfile) => {
              HostRow({
                host: host,
                onOpen: (selected: HostProfile) => {
                  this.openHost(selected);
                },
                onEdit: (selected: HostProfile) => {
                  this.editingHostId = selected.id;
                  this.currentView = 'edit';
                }
              })
            }, (host: HostProfile) => host.id)
          }
          .width('100%')
        }
        .layoutWeight(1)
        .width('100%')
        .scrollBar(BarState.Off)
      }

      Blank()

      Button('＋ 配对电脑')
        .fontSize(15)
        .fontWeight(FontWeight.Medium)
        .width('100%')
        .height(44)
        .backgroundColor($r('app.color.accent_blue'))
        .fontColor($r('app.color.on_accent'))
        .onClick(() => {
          this.currentView = 'pair';
        })
      Button('设置')
        .fontSize(15)
        .width('100%')
        .height(44)
        .backgroundColor($r('app.color.bg_raised'))
        .fontColor($r('app.color.text_primary'))
        .onClick(() => {
          this.currentView = 'settings';
        })
    }
    .padding(18)
    .width('100%')
    .height('100%')
    .alignItems(HorizontalAlign.Start)
    .backgroundColor($r('app.color.bg_panel'))
  }

  @Builder
  welcomePane() {
    Column({ space: 14 }) {
      Text(this.hosts.length === 0 ? '配对一台运行 Orca 的电脑' : '选择左侧的电脑打开 Orca')
        .fontSize(28)
        .fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.text_primary'))
      Text(
        this.hosts.length === 0
          ? 'Orca Harmony 是桌面端 Orca 的伴侣客户端。在电脑上打开 Orca，进入 Settings → Mobile 显示配对二维码，然后在「配对电脑」中点击「扫码配对」。所有会话、终端与文件仍由桌面端运行与保存，并通过端到端加密连接传送到这台平板。'
          : '宿主界面由桌面端 Orca 提供，并通过 ArkWeb 安全渲染。点击左侧电脑即可继续，也可以重新配对另一台电脑。'
      )
        .fontSize(15)
        .fontColor($r('app.color.text_secondary'))
        .lineHeight(24)
        .constraintSize({ maxWidth: 640 })
      Row({ space: 12 }) {
        Button('配对电脑')
          .fontSize(15)
          .height(44)
          .backgroundColor($r('app.color.accent_blue'))
          .fontColor($r('app.color.on_accent'))
          .onClick(() => {
            this.currentView = 'pair';
          })
        Button('设置')
          .fontSize(15)
          .height(44)
          .backgroundColor($r('app.color.bg_raised'))
          .fontColor($r('app.color.text_primary'))
          .onClick(() => {
            this.currentView = 'settings';
          })
      }
    }
    .padding(48)
    .width('100%')
    .height('100%')
    .alignItems(HorizontalAlign.Start)
    .justifyContent(FlexAlign.Center)
    .backgroundColor($r('app.color.bg_base'))
  }

  build() {
    Column() {
      if (this.currentView === 'host' && this.activeHost() !== null) {
        HostShellPanel({
          host: this.activeHost() as HostProfile,
          onBack: () => {
            this.currentView = 'hosts';
          }
        })
      } else if (this.isWide) {
        Row() {
          Column() {
            this.sidebar()
          }
          .width(300)
          .height('100%')
          .border({ width: { right: 1 }, color: $r('app.color.border_subtle') })

          Column() {
            if (this.currentView === 'pair') {
              PairingPanel({
                onPaired: (host: HostProfile) => {
                  this.handlePaired(host);
                },
                onCancel: () => {
                  this.currentView = 'hosts';
                }
              })
            } else if (this.currentView === 'settings') {
              SettingsPanel({
                settings: this.settings,
                onAppearanceChange: (value: AppearanceSetting) => {
                  this.handleAppearance(value);
                },
                onLanguageChange: (value: string) => {
                  this.handleLanguage(value);
                },
                onBack: () => {
                  this.currentView = 'hosts';
                }
              })
            } else if (this.currentView === 'edit' && this.editingHost() !== null) {
              HostEditPanel({
                host: this.editingHost() as HostProfile,
                onChanged: (updated: HostProfile) => {
                  this.reloadHosts();
                },
                onRemoved: (removedId: string) => {
                  HostManager.remove(removedId);
                  this.reloadHosts();
                  this.currentView = 'hosts';
                },
                onBack: () => {
                  this.currentView = 'hosts';
                }
              })
            } else {
              this.welcomePane()
            }
          }
          .layoutWeight(1)
          .height('100%')
        }
        .width('100%')
        .height('100%')
      } else if (this.currentView === 'hosts') {
        Column() {
          this.sidebar()
        }
        .width('100%')
        .height('100%')
      } else if (this.currentView === 'pair') {
        PairingPanel({
          onPaired: (host: HostProfile) => {
            this.handlePaired(host);
          },
          onCancel: () => {
            this.currentView = 'hosts';
          }
        })
      } else if (this.currentView === 'settings') {
        SettingsPanel({
          settings: this.settings,
          onAppearanceChange: (value: AppearanceSetting) => {
            this.handleAppearance(value);
          },
          onLanguageChange: (value: string) => {
            this.handleLanguage(value);
          },
          onBack: () => {
            this.currentView = 'hosts';
          }
        })
      } else if (this.editingHost() !== null) {
        HostEditPanel({
          host: this.editingHost() as HostProfile,
          onChanged: (updated: HostProfile) => {
            this.reloadHosts();
          },
          onRemoved: (removedId: string) => {
            HostManager.remove(removedId);
            this.reloadHosts();
            this.currentView = 'hosts';
          },
          onBack: () => {
            this.currentView = 'hosts';
          }
        })
      } else {
        this.welcomePane()
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.bg_base'))
    .onAreaChange((oldValue: Area, newValue: Area) => {
      const width = parseFloat(newValue.width.toString());
      if (!isNaN(width)) {
        this.isWide = width >= 720;
      }
    })
  }
}
