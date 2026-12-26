import React, { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import {
  Host,
  ModalBottomSheet,
  RNHostView,
  type ModalBottomSheetRef,
} from "@expo/ui/jetpack-compose";
import { createBinderlessComponent } from "../../adapter";
import { ModalApi } from "@a2ui/web_core/v0_9/basic_catalog";

export const Modal = createBinderlessComponent(ModalApi, ({ context, buildChild }) => {
  const [isOpen, setIsOpen] = useState(false);
  const sheetRef = useRef<ModalBottomSheetRef>(null);
  const props = useModalProps(context);

  const closeSheet = async () => {
    await sheetRef.current?.hide();
    setIsOpen(false);
  };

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
          {isOpen ? (
            <ModalBottomSheet
              ref={sheetRef}
              onDismissRequest={() => {
                setIsOpen(false);
              }}
              showDragHandle
            >
              <RNHostView matchContents>
                <View
                  className="px-5 pb-6 pt-2"
                  onAccessibilityEscape={() => {
                    void closeSheet();
                  }}
                >
                  {props.content ? buildChild(props.content) : null}
                </View>
              </RNHostView>
            </ModalBottomSheet>
          ) : null}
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
