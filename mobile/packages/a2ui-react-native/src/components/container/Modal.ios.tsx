import React, { useCallback, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { BottomSheet, Group, Host, RNHostView } from "@expo/ui/swift-ui";
import {
  presentationDetents,
  presentationDragIndicator,
} from "@expo/ui/swift-ui/modifiers";
import { createBinderlessComponent } from "../../adapter";
import { ModalApi } from "@a2ui/web_core/v0_9/basic_catalog";

export const Modal = createBinderlessComponent(ModalApi, ({ context, buildChild }) => {
  const [isOpen, setIsOpen] = useState(false);
  const props = useModalProps(context);

  return (
    <>
      <View className="relative w-full">
        {props.trigger ? buildChild(props.trigger) : null}
        <Pressable
          accessibilityRole="button"
          onPress={() => setIsOpen(true)}
          style={StyleSheet.absoluteFill}
        />
      </View>

      <View pointerEvents="box-none" style={{ position: "absolute" }}>
        <Host matchContents>
          <BottomSheet
            isPresented={isOpen}
            onIsPresentedChange={setIsOpen}
          >
            <Group
              modifiers={[
                presentationDetents(["medium", "large"]),
                presentationDragIndicator("visible"),
              ]}
            >
              <RNHostView>
                <View className="px-5 pb-6 pt-8">
                  {props.content ? buildChild(props.content) : null}
                </View>
              </RNHostView>
            </Group>
          </BottomSheet>
        </Host>
      </View>
    </>
  );
});

function useModalProps(context: { componentModel: { properties: Record<string, unknown>; onUpdated: { subscribe: (listener: () => void) => { unsubscribe: () => void } } } }) {
  const subscribe = useCallback(
    (listener: () => void) => {
      const sub = context.componentModel.onUpdated.subscribe(listener);
      return () => sub.unsubscribe();
    },
    [context],
  );

  const getSnapshot = useCallback(
    () => context.componentModel.properties,
    [context],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot) as {
    trigger?: string;
    content?: string;
  };
}
