import { HostManager } from '../core/app/host-manager';
import { endpointHostLabel, HostProfile } from '../core/model/host';
import { HostStore } from '../core/storage/host-store';

@Component
export struct HostEditPanel {
  @Prop host: HostProfile = {
    id: '',
    name: '',
    endpoint: '',
    publicKeyB64: '',
    lastConnected: 0,
    createdAt: 0
  };
  onChanged: (host: HostProfile) => void = () => {
  };
  onRemoved: (hostId: string) => void = () => {
  };
  onBack: () => void = () => {
  };

  @State name: string = '';
  @State endpoint: string = '';
  @State message: string = '';
  @State messageOk: boolean = true;
  @State confirmingRemove: boolean = false;

  aboutToAppear(): void {
    this.name = this.host.name;
    this.endpoint = this.host.endpoint;
  }

  private normalizeEndpoint(raw: string): string {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return '';
    }
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
      return trimmed;
    }
    return `ws://${trimmed}`;
  }

  private save(): void {
    const endpoint = this.normalizeEndpoint(this.endpoint);
    if (endpoint.length === 0 || (!endpoint.startsWith('ws://') && !endpoint.startsWith('wss://'))) {
      this.message = '地址格式无效，示例：ws://192.168.1.10:6768';
      this.messageOk = false;
      return;
    }
    const next: HostProfile = {
      id: this.host.id,
      name: this.name.trim().length > 0 ? this.name.trim() : endpointHostLabel(endpoint),
      endpoint: endpoint,
      publicKeyB64: this.host.publicKeyB64,
      lastConnected: this.host.lastConnected,
      createdAt: this.host.createdAt
    };
    if (this.host.pairedDeviceId !== undefined) {
      next.pairedDeviceId = this.host.pairedDeviceId;
    }
    if (this.host.installationId !== undefined) {
      next.installationId = this.host.installationId;
    }
    if (this.host.appVersion !== undefined) {
      next.appVersion = this.host.appVersion;
    }
    if (!HostStore.updateHost(next)) {
      this.message = '保存失败。';
      this.messageOk = false;
      return;
    }
    if (endpoint !== this.host.endpoint) {
      HostManager.reconnectWithHost(next);
    }
    this.message = '已保存。';
    this.messageOk = true;
    this.onChanged(next);
  }

  private remove(): void {
    if (!this.confirmingRemove) {
      this.confirmingRemove = true;
      this.message = '再次点击「确认移除」将删除此电脑的配对与凭据。';
      this.messageOk = false;
      return;
    }
    HostManager.remove(this.host.id);
    HostStore.removeHost(this.host.id);
    this.onRemoved(this.host.id);
  }

  build() {
    Scroll() {
      Column({ space: 16 }) {
        Row() {
          Button('返回')
            .fontSize(14)
            .backgroundColor(Color.Transparent)
            .fontColor($r('app.color.text_secondary'))
            .onClick(() => {
              this.onBack();
            })
          Text('编辑电脑')
            .fontSize(24)
            .fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.text_primary'))
            .margin({ left: 8 })
        }
        .width('100%')

        Column({ space: 8 }) {
          Text('显示名称')
            .fontSize(14)
            .fontColor($r('app.color.text_secondary'))
          TextInput({ text: this.name, placeholder: this.host.name })
            .fontSize(15)
            .fontColor($r('app.color.text_primary'))
            .placeholderColor($r('app.color.text_muted'))
            .backgroundColor($r('app.color.bg_raised'))
            .borderRadius(10)
            .height(44)
            .width('100%')
            .onChange((value: string) => {
              this.name = value;
            })
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%')

        Column({ space: 8 }) {
          Text('连接地址')
            .fontSize(14)
            .fontColor($r('app.color.text_secondary'))
          TextInput({ text: this.endpoint, placeholder: 'ws://192.168.1.10:6768' })
            .fontSize(15)
            .fontColor($r('app.color.text_primary'))
            .placeholderColor($r('app.color.text_muted'))
            .backgroundColor($r('app.color.bg_raised'))
            .borderRadius(10)
            .height(44)
            .width('100%')
            .onChange((value: string) => {
              this.endpoint = value;
            })
          Text('修改地址不会重新配对，用于桌面端 IP / 端口变化（例如局域网与 Tailscale 切换）。')
            .fontSize(12)
            .fontColor($r('app.color.text_muted'))
            .lineHeight(18)
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%')

        Row({ space: 12 }) {
          Button('保存')
            .fontSize(15)
            .height(42)
            .backgroundColor($r('app.color.accent_blue'))
            .fontColor($r('app.color.on_accent'))
            .onClick(() => {
              this.save();
            })
          Button(this.confirmingRemove ? '确认移除' : '移除电脑')
            .fontSize(15)
            .height(42)
            .backgroundColor($r('app.color.bg_raised'))
            .fontColor($r('app.color.status_red'))
            .onClick(() => {
              this.remove();
            })
        }
        .width('100%')

        if (this.message.length > 0) {
          Text(this.message)
            .fontSize(14)
            .fontColor(this.messageOk ? $r('app.color.status_green') : $r('app.color.status_red'))
        }

        Column({ space: 6 }) {
          Text('设备信息')
            .fontSize(15)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary'))
          Text('地址：' + this.host.endpoint)
            .fontSize(13)
            .fontColor($r('app.color.text_secondary'))
          Text('主机公钥：' + this.host.publicKeyB64)
            .fontSize(12)
            .fontColor($r('app.color.text_muted'))
          if (this.host.appVersion !== undefined && this.host.appVersion.length > 0) {
            Text('桌面端版本：' + this.host.appVersion)
              .fontSize(13)
              .fontColor($r('app.color.text_secondary'))
          }
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%')
      }
      .padding(32)
      .width('100%')
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.bg_base'))
    .align(Alignment.Top)
  }
}
