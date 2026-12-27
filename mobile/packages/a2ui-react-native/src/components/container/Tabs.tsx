import React, { useState } from "react";
import { View, Text, Pressable, ScrollView } from "react-native";
import { createReactComponent } from "../../adapter";
import { TabsApi } from "@a2ui/web_core/v0_9/basic_catalog";

export const Tabs = createReactComponent(TabsApi, ({ props, buildChild }) => {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const tabs: { title?: unknown; child: string }[] = props.tabs || [];
  // An agent update may shrink the list under the selection; an invalid index shows the first tab.
  const activeIndex = selectedIndex < tabs.length ? selectedIndex : 0;
  const activeTab = tabs[activeIndex];

  return (
    <View className="my-a2ui-leaf w-full">
      <View className="mb-a2ui-leaf border-b border-a2ui-border dark:border-a2ui-dark-border">
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerClassName="flex-row"
        >
          {tabs.map((tab, idx) => {
            const active = activeIndex === idx;
            const title = typeof tab.title === "string" ? tab.title : "";
            return (
              <Pressable
                key={`${title}-${idx}`}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                onPress={() => setSelectedIndex(idx)}
                className={`border-b-2 px-4 py-3 ${
                  active
                    ? "border-a2ui-text dark:border-a2ui-dark-text"
                    : "border-transparent"
                }`}
              >
                <Text
                  className={`text-sm ${
                    active
                      ? "font-semibold text-a2ui-text dark:text-a2ui-dark-text"
                      : "font-medium text-a2ui-text-muted dark:text-a2ui-dark-text-muted"
                  }`}
                >
                  {title}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
      <View>{activeTab ? buildChild(activeTab.child) : null}</View>
    </View>
  );
});
